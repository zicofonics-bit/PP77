import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import type { TrackSignalActivityTuple } from '../../cassette/TapeActivity';
import {
  getMonoInsertCatalog,
  getProcessorDescriptor,
  getStereoMasterCatalog,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import type { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import {
  buildChannelInputSelectorModel,
  parseChannelInputSelectorValue,
} from '../../audio/AudioInputCatalog';
import {
  type AudioInputDeviceInfo,
  type EngineLiveTelemetry,
} from '../../engine/AudioEngine';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../../machines/HardwareModuleCatalog';
import type { MachineId } from '../../machines/Machine';
import {
  createDefaultMm30SessionState,
  Mm30ChannelInputSource,
  Mm30ChannelState,
  Mm30SessionState,
} from '../../machines/yamahaMt44/Mm30MixerUnit';
import {
  createDefaultPb44SessionState,
  Pb44DestJackId,
  Pb44MixerOutSelect,
  Pb44PatchCord,
  Pb44SessionState,
  Pb44SourceJackId,
} from '../../machines/yamahaMt44/Pb44PatchbayUnit';
import {
  MM30_GRAPHIC_EQ_FREQUENCIES_HZ,
  YAMAHA_MM30_CONFIG,
} from '../../machines/yamahaMt44/YamahaMm30Config';
import { YAMAHA_MT44_CONFIG } from '../../machines/yamahaMt44/YamahaMt44Config';
import type {
  Mt44DolbyMode,
  Mt44TrackIndex,
  YamahaMt44SystemSessionExtension,
} from '../../machines/yamahaMt44/YamahaMt44Types';
import type {
  ProcessorRackSlotConfig,
  SendInsertTap,
  UniversalReturnChannelConfig,
} from '../../routing/UniversalRoutingTypes';
import type { ChannelMixerState, LoopRangeState, TransportSnapshot } from '../../session/Session';
import type { TrackState } from '../../session/Track';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { MasterOutputLedMeter } from '../meters/MasterOutputLedMeter';
import { ChannelInputSignalDot } from '../meters/ChannelInputSignalDot';
import { TapeTimelinePanel } from '../transport/TapeTimelinePanel';
import {
  YamahaCassetteWindow,
  YamahaPeakLevelStrip,
  YamahaQuarterInchJack,
  YamahaVerticalBankFader,
} from './YamahaHardwareParts';

export interface YamahaChannelFxSendInfo {
  gain: number;
  insertTap: SendInsertTap;
}

export interface YamahaRb30RackViewProps {
  extension: YamahaMt44SystemSessionExtension;
  primaryCassette?: CassetteState | null;
  transport: TransportSnapshot;
  telemetry: KernelTelemetrySnapshot;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onUpdateExtension: (
    updater: (prev: YamahaMt44SystemSessionExtension) => YamahaMt44SystemSessionExtension
  ) => void;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRecord: () => void;
  onRecordReady: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onZeroReturn: () => void;
  onResetCounter: () => void;
  onSetPitch: (fraction: number) => void;
  onSetZeroReturnMode: (mode: 'stop' | 'play') => void;
  onSetPhonesLevel: (level: number) => void;
  onSeekMeters?: (meters: number) => void;
  onOpenCassetteDialog?: () => void;
  onOpenFxRoutingForPoint?: (pointId: string) => void;

  // Enrutamiento de entradas físicas multicanal
  channels?: readonly ChannelMixerState[];
  audioInputDevices?: readonly AudioInputDeviceInfo[];
  availablePhysicalInputs?: number;
  micConnected?: boolean;
  inputSignalLevels?: readonly number[];
  subscribeChannelInputSignal?: (
    channelIndex: number,
    cb: (level: number) => void
  ) => () => void;
  onChannelAudioInputChange?: (channelIndex: number, deviceId: string, inputChannel: number) => void;
  onDetectAudioDevices?: () => void;
  onEnsureAudioDevices?: () => void;
  onTriggerSynthNote?: (freq: number) => void;

  // Línea de tiempo, actividad de pistas y ajustes de Loop
  tracks?: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
  onToggleLoop?: () => void;

  // Extensiones creativas universales C.A.S.E. (compartidas por todos los modelos)
  channelInputInsertSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  channelPostEqSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  channelFxSends?: readonly { fxA: YamahaChannelFxSendInfo; fxB: YamahaChannelFxSendInfo }[];
  channelFxCounts?: readonly number[];
  onSelectChannelSlotProcessor?: (
    channelIdx: number,
    slotId: string,
    processorType: UniversalProcessorType
  ) => void;
  onToggleChannelInsertBypass?: (slotId: string) => void;
  onEditChannelInsertSlot?: (channelIdx: number, slotId: string) => void;
  onSwapChannelPostEqInserts?: (channelIdx: number) => void;
  onChannelFxSendChange?: (
    channelIdx: number,
    busId: 'fx-bus-1' | 'fx-bus-2',
    patch: { gain?: number; insertTap?: SendInsertTap }
  ) => void;
  onFocusChannelFx?: (channelIdx: number) => void;
  onRestoreFactoryPreEq?: () => void;

  // Master FX A/B estéreo + Cadena de inserciones Master L/R (M1 / M2 / M3)
  masterFxASlots?: readonly ProcessorRackSlotConfig[];
  masterFxBSlots?: readonly ProcessorRackSlotConfig[];
  masterFxABusChainBypassed?: boolean;
  masterFxBBusChainBypassed?: boolean;
  masterFxAReturn?: UniversalReturnChannelConfig | null;
  masterFxBReturn?: UniversalReturnChannelConfig | null;
  onChangeMasterFxProcessor?: (
    busId: 'fx-bus-1' | 'fx-bus-2',
    processorType: UniversalProcessorType
  ) => void;
  onToggleMasterFxBypass?: (busId: 'fx-bus-1' | 'fx-bus-2') => void;
  onEditMasterFx?: (busId: 'fx-bus-1' | 'fx-bus-2') => void;
  onUpdateMasterFxReturn?: (
    returnId: 'return-1' | 'return-2',
    patch: Partial<UniversalReturnChannelConfig>
  ) => void;
  masterInsertSlots?: readonly ProcessorRackSlotConfig[];
  masterInsertChainBypassed?: boolean;
  onSelectMasterInsertProcessor?: (slotId: string, processorType: UniversalProcessorType) => void;
  onToggleMasterInsertBypass?: (slotId: string) => void;
  onEditMasterInsertSlot?: (slotId: string, slotIndex: number) => void;
  onToggleMasterChainBypass?: () => void;
  onAutomationTouch?: (target: string, touched: boolean) => void;
}

const LED_SEGMENTS = YAMAHA_MT44_CONFIG.metering.segmentThresholdsDb.value;

const GRAPHIC_EQ_LABELS = ['60', '150', '400', '1k', '2.4k', '6k', '15k'] as const;

const PB44_SOURCES: readonly { id: Pb44SourceJackId; label: string; group: 'MM30' | 'MT44' }[] = [
  { id: 'mm30-tape-out-1', label: 'MM30 TOUT 1', group: 'MM30' },
  { id: 'mm30-tape-out-2', label: 'MM30 TOUT 2', group: 'MM30' },
  { id: 'mm30-tape-out-3', label: 'MM30 TOUT 3', group: 'MM30' },
  { id: 'mm30-tape-out-4', label: 'MM30 TOUT 4', group: 'MM30' },
  { id: 'mm30-line-out-l', label: 'MM30 BUS L', group: 'MM30' },
  { id: 'mm30-line-out-r', label: 'MM30 BUS R', group: 'MM30' },
  { id: 'mt44-line-out-1', label: 'MT44 OUT 1', group: 'MT44' },
  { id: 'mt44-line-out-2', label: 'MT44 OUT 2', group: 'MT44' },
  { id: 'mt44-line-out-3', label: 'MT44 OUT 3', group: 'MT44' },
  { id: 'mt44-line-out-4', label: 'MT44 OUT 4', group: 'MT44' },
];

const PB44_DESTS: readonly { id: Pb44DestJackId; label: string; group: 'MT44' | 'MM30' }[] = [
  { id: 'mt44-line-in-1', label: 'MT44 IN 1', group: 'MT44' },
  { id: 'mt44-line-in-2', label: 'MT44 IN 2', group: 'MT44' },
  { id: 'mt44-line-in-3', label: 'MT44 IN 3', group: 'MT44' },
  { id: 'mt44-line-in-4', label: 'MT44 IN 4', group: 'MT44' },
  { id: 'mm30-tape-in-1', label: 'MM30 TIN 1', group: 'MM30' },
  { id: 'mm30-tape-in-2', label: 'MM30 TIN 2', group: 'MM30' },
  { id: 'mm30-tape-in-3', label: 'MM30 TIN 3', group: 'MM30' },
  { id: 'mm30-tape-in-4', label: 'MM30 TIN 4', group: 'MM30' },
];

function computeMechanicalCounter3Digits(posMeters: number, zeroRefMeters: number): string {
  const hubR = 0.011;
  const thickness = 0.000015;
  const turns = (m: number) => {
    const r = Math.sqrt(hubR * hubR + (Math.max(0, m) * thickness) / Math.PI);
    return (r - hubR) / thickness;
  };
  const counts = Math.round((turns(posMeters) - turns(zeroRefMeters)) / 1.12);
  const wrapped = ((counts % 1000) + 1000) % 1000;
  return String(wrapped).padStart(3, '0');
}

function vuToDbApprox(vu: number): number {
  if (!Number.isFinite(vu) || vu <= 1e-4) return -60;
  return Math.max(-60, Math.min(12, 20 * Math.log10(vu)));
}

function computeBbdReadout(timeNorm: number): { delayMs: number; clockKhz: number } {
  const t = Math.max(0, Math.min(1, timeNorm));
  const minMs = 18;
  const maxMs = 102;
  const delayMs = minMs * Math.pow(maxMs / minMs, t);
  const clockKhz = 1024 / delayMs;
  return { delayMs, clockKhz };
}

function extractMm30State(ext: YamahaMt44SystemSessionExtension): Mm30SessionState {
  const raw = ext.mm30 as Partial<Mm30SessionState> | undefined;
  const def = createDefaultMm30SessionState();
  if (!raw || typeof raw !== 'object') return def;
  const channels =
    Array.isArray(raw.channels) && raw.channels.length === 4
      ? (raw.channels as [Mm30ChannelState, Mm30ChannelState, Mm30ChannelState, Mm30ChannelState])
      : def.channels;
  return {
    channels,
    auxInLevel: typeof raw.auxInLevel === 'number' ? raw.auxInLevel : def.auxInLevel,
    echo: raw.echo ? { ...def.echo, ...raw.echo } : def.echo,
    graphicEqEnabled:
      typeof raw.graphicEqEnabled === 'boolean' ? raw.graphicEqEnabled : def.graphicEqEnabled,
    graphicEqBandsDb:
      Array.isArray(raw.graphicEqBandsDb) && raw.graphicEqBandsDb.length === 7
        ? (raw.graphicEqBandsDb as Mm30SessionState['graphicEqBandsDb'])
        : def.graphicEqBandsDb,
    masterFader: typeof raw.masterFader === 'number' ? raw.masterFader : def.masterFader,
    phonesLevel: typeof raw.phonesLevel === 'number' ? raw.phonesLevel : def.phonesLevel,
  };
}

function extractPb44State(ext: YamahaMt44SystemSessionExtension): Pb44SessionState {
  const raw = ext.pb44 as Partial<Pb44SessionState> | undefined;
  const def = createDefaultPb44SessionState();
  if (!raw || typeof raw !== 'object') return def;
  return {
    mixerOutSelectors:
      Array.isArray(raw.mixerOutSelectors) && raw.mixerOutSelectors.length === 4
        ? (raw.mixerOutSelectors as Pb44SessionState['mixerOutSelectors'])
        : def.mixerOutSelectors,
    recAccessoryPatched:
      Array.isArray(raw.recAccessoryPatched) && raw.recAccessoryPatched.length === 4
        ? (raw.recAccessoryPatched as Pb44SessionState['recAccessoryPatched'])
        : def.recAccessoryPatched,
    replayAccessoryPatched:
      Array.isArray(raw.replayAccessoryPatched) && raw.replayAccessoryPatched.length === 4
        ? (raw.replayAccessoryPatched as Pb44SessionState['replayAccessoryPatched'])
        : def.replayAccessoryPatched,
    patchCords: Array.isArray(raw.patchCords) ? (raw.patchCords as Pb44PatchCord[]) : [],
  };
}

function computeFastLedMask(db: number): number {
  let mask = 0;
  for (let i = 0; i < LED_SEGMENTS.length; i++) {
    if (db >= LED_SEGMENTS[i]) mask |= 1 << i;
  }
  return mask;
}

const FastLedBargraphBars = React.memo<{ mask: number }>(({ mask }) => (
  <>
    {LED_SEGMENTS.map((thresh, i) => {
      const isRed = thresh >= 0;
      const lit = (mask & (1 << i)) !== 0;
      const bg = lit
        ? isRed
          ? 'bg-[#ef3b2d] shadow-[0_0_5px_rgba(239,59,45,0.85)]'
          : 'bg-[#22c55e] shadow-[0_0_4px_rgba(34,197,94,0.75)]'
        : isRed
        ? 'bg-[#321517]'
        : 'bg-[#12291a]';
      return (
        <div
          key={thresh}
          title={`${thresh > 0 ? `+${thresh}` : thresh} dB`}
          className={`h-[3.5px] w-full rounded-[1px] ${bg}`}
        />
      );
    })}
  </>
));

const FastLedBargraph: React.FC<{ label: string; db: number }> = React.memo(({ label, db }) => {
  const mask = computeFastLedMask(db);
  const ariaLabelText = `${label} ${db > -55 ? `${db.toFixed(1)} dB` : '-∞ dB'}`;
  return (
    <div className="flex flex-col items-center gap-[2px] select-none w-full">
      <div
        style={{ contain: 'layout style paint' }}
        className="w-full max-w-[22px] flex flex-col-reverse gap-[2px] bg-[#080a0e] border border-[#2a313e] rounded-[2px] p-[2.5px]"
        aria-label={ariaLabelText}
      >
        <FastLedBargraphBars mask={mask} />
      </div>
    </div>
  );
});

export const YamahaRb30RackView: React.FC<YamahaRb30RackViewProps> = React.memo(({
  extension,
  primaryCassette = null,
  transport,
  telemetry,
  subscribeLiveTelemetry,
  onUpdateExtension,
  onPlay,
  onStop,
  onPause,
  onRecord,
  onRecordReady,
  onRewind,
  onFastForward,
  onZeroReturn,
  onResetCounter,
  onSetPitch,
  onSetZeroReturnMode,
  onSetPhonesLevel,
  onSeekMeters,
  onOpenCassetteDialog,
  onOpenFxRoutingForPoint,
  channels = [],
  audioInputDevices = [],
  availablePhysicalInputs = 2,
  micConnected = false,
  inputSignalLevels = [0, 0, 0, 0],
  subscribeChannelInputSignal,
  onChannelAudioInputChange,
  onDetectAudioDevices,
  onEnsureAudioDevices,
  onTriggerSynthNote,
  tracks,
  signalActivity,
  loop,
  loopError,
  onSetLoopIn,
  onSetLoopOut,
  onClearLoop,
  onToggleLoop,
  channelInputInsertSlotLists,
  channelPostEqSlotLists,
  channelFxSends,
  channelFxCounts,
  onSelectChannelSlotProcessor,
  onToggleChannelInsertBypass,
  onEditChannelInsertSlot,
  onSwapChannelPostEqInserts,
  onChannelFxSendChange,
  onFocusChannelFx,
  onRestoreFactoryPreEq,
  masterFxASlots,
  masterFxBSlots,
  masterFxABusChainBypassed = false,
  masterFxBBusChainBypassed = false,
  masterFxAReturn = null,
  masterFxBReturn = null,
  onChangeMasterFxProcessor,
  onToggleMasterFxBypass,
  onEditMasterFx,
  onUpdateMasterFxReturn,
  masterInsertSlots,
  masterInsertChainBypassed = false,
  onSelectMasterInsertProcessor,
  onToggleMasterInsertBypass,
  onEditMasterInsertSlot,
  onToggleMasterChainBypass,
  onAutomationTouch,
}) => {
  const [pendingSourceJack, setPendingSourceJack] = useState<Pb44SourceJackId | null>(null);
  const activeTouchTargetRef = useRef<string | null>(null);
  const onAutomationTouchRef = useRef(onAutomationTouch);
  onAutomationTouchRef.current = onAutomationTouch;

  const beginTouch = (target: string) => {
    if (activeTouchTargetRef.current && activeTouchTargetRef.current !== target) {
      onAutomationTouchRef.current?.(activeTouchTargetRef.current, false);
    }
    activeTouchTargetRef.current = target;
    onAutomationTouchRef.current?.(target, true);
  };

  const endTouch = () => {
    if (activeTouchTargetRef.current) {
      const target = activeTouchTargetRef.current;
      activeTouchTargetRef.current = null;
      onAutomationTouchRef.current?.(target, false);
    }
  };

  useEffect(() => {
    return () => endTouch();
  }, []);

  const preampCatalog = useMemo(() => listPreampHardwareModules(), []);
  const eqCatalog = useMemo(() => listEqualizerHardwareModules(), []);
  const monoInsertGroups = useMemo(() => {
    const monoCatalog = getMonoInsertCatalog();
    const cats: Array<{ key: UniversalProcessorDescriptor['category']; label: string }> = [
      { key: 'saturation', label: 'Distorsión, Overdrive y Fuzz' },
      { key: 'dynamics', label: 'Dinámica y Compresión' },
      { key: 'eq', label: 'Ecualización de Estudio' },
      { key: 'filter', label: 'Filtros, Auto-Wah y Ring Mod' },
      { key: 'pitch', label: 'Pitch y Octavadores' },
      { key: 'modulation', label: 'Modulación (Mono)' },
      { key: 'time', label: 'Delay y Reverb (Mono)' },
    ];
    return cats
      .map((cat) => ({
        ...cat,
        items: monoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
      }))
      .filter((g) => g.items.length > 0);
  }, []);
  const stereoSendGroups = useMemo(() => {
    const stereoCatalog = getStereoMasterCatalog();
    const cats: Array<{ key: UniversalProcessorDescriptor['category']; label: string }> = [
      { key: 'time', label: 'Delay, Reverb y Rack (Estéreo)' },
      { key: 'modulation', label: 'Chorus, Flanger, Phaser y Mod (Estéreo)' },
      { key: 'spatial', label: 'Imagen Espacial (Estéreo)' },
      { key: 'saturation', label: 'Distorsión, Overdrive y Fuzz' },
      { key: 'pitch', label: 'Pitch y Octavadores' },
      { key: 'filter', label: 'Filtros, Auto-Wah y Ring Mod' },
      { key: 'dynamics', label: 'Compresión y Dinámica' },
      { key: 'eq', label: 'Ecualización de Estudio' },
    ];
    return cats
      .map((cat) => ({
        ...cat,
        items: stereoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
      }))
      .filter((g) => g.items.length > 0);
  }, []);
  const masteringGroups = useMemo(() => {
    const stereoCatalog = getStereoMasterCatalog();
    const cats: Array<{ key: UniversalProcessorDescriptor['category']; label: string }> = [
      { key: 'eq', label: 'Ecualización y Mastering (Estéreo)' },
      { key: 'dynamics', label: 'Compresión, Limitación y Mastering' },
      { key: 'saturation', label: 'Saturación de Cinta, Calidez y Distorsión' },
      { key: 'spatial', label: 'Imagen Espacial M/S y Profundidad (Estéreo)' },
      { key: 'time', label: 'Reverb, Delay y Rack (Estéreo)' },
      { key: 'modulation', label: 'Chorus, Flanger, Phaser y Mod (Estéreo)' },
      { key: 'filter', label: 'Filtros, Auto-Wah y Ring Mod' },
      { key: 'pitch', label: 'Pitch y Octavadores' },
    ];
    return cats
      .map((cat) => ({
        ...cat,
        items: stereoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
      }))
      .filter((g) => g.items.length > 0);
  }, []);

  const mt44 = extension.mt44;
  const mm30 = useMemo(() => extractMm30State(extension), [extension]);
  const pb44 = useMemo(() => extractPb44State(extension), [extension]);

  const hasCustomMm30PreOrEq = mm30.channels.some(
    (ch) =>
      (ch.preampModelId ?? 'yamaha-mt44') !== 'yamaha-mt44' ||
      (ch.eqModelId ?? 'yamaha-mt44') !== 'yamaha-mt44'
  );

  const isFourTrack = mt44.hasReflectiveFoil;
  const isRecordingState =
    transport.state === 'RECORD' ||
    transport.state === 'RECORD_PAUSE' ||
    transport.state === 'RECORD_READY';
  const pitchLockedByStereoRecord = !isFourTrack && isRecordingState;
  const counterDigits = computeMechanicalCounter3Digits(
    transport.positionMeters,
    transport.zeroReferenceMeters
  );
  const bbdReadout = computeBbdReadout(mm30.echo.time);

  const patchMt44 = (
    mutator: (
      prev: YamahaMt44SystemSessionExtension['mt44']
    ) => YamahaMt44SystemSessionExtension['mt44']
  ) => {
    onUpdateExtension((prev) => ({
      ...prev,
      mt44: mutator(prev.mt44),
    }));
  };

  const patchMm30 = (mutator: (prev: Mm30SessionState) => Mm30SessionState) => {
    onUpdateExtension((prev) => ({
      ...prev,
      mm30: mutator(extractMm30State(prev)) as unknown as Record<string, unknown>,
    }));
  };

  const patchPb44 = (mutator: (prev: Pb44SessionState) => Pb44SessionState) => {
    onUpdateExtension((prev) => ({
      ...prev,
      pb44: mutator(extractPb44State(prev)) as unknown as Record<string, unknown>,
    }));
  };

  const handleTrackModeToggle = (idx: Mt44TrackIndex) => {
    if (!isFourTrack && idx >= 2) return;
    patchMt44((prev) => {
      const tracks = prev.tracks.map((tr, i) =>
        i === idx ? { ...tr, mode: tr.mode === 'rec' ? ('play' as const) : ('rec' as const) } : tr
      ) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
      return { ...prev, tracks };
    });
  };

  const handleTrackDolby = (idx: Mt44TrackIndex, mode: Mt44DolbyMode) => {
    patchMt44((prev) => {
      const tracks = prev.tracks.map((tr, i) =>
        i === idx ? { ...tr, dolbyMode: mode } : tr
      ) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
      return { ...prev, tracks };
    });
  };

  const handleTrackRecLevel = (idx: Mt44TrackIndex, val: number) => {
    patchMt44((prev) => {
      const tracks = prev.tracks.map((tr, i) =>
        i === idx ? { ...tr, recLevel: val } : tr
      ) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
      return { ...prev, tracks };
    });
  };

  const handleMm30ChannelUpdate = (idx: number, patch: Partial<Mm30ChannelState>) => {
    patchMm30((prev) => {
      const channels = prev.channels.map((ch, i) =>
        i === idx ? { ...ch, ...patch } : ch
      ) as Mm30SessionState['channels'];
      return { ...prev, channels };
    });
  };

  const handleDestJackClick = (dest: Pb44DestJackId) => {
    if (pendingSourceJack) {
      patchPb44((prev) => {
        const filtered = prev.patchCords.filter((c) => c.to !== dest);
        return {
          ...prev,
          patchCords: [
            ...filtered,
            { id: `${pendingSourceJack}->${dest}`, from: pendingSourceJack, to: dest },
          ],
        };
      });
      setPendingSourceJack(null);
      return;
    }
    if (pb44.patchCords.some((c) => c.to === dest)) {
      patchPb44((prev) => ({
        ...prev,
        patchCords: prev.patchCords.filter((c) => c.to !== dest),
      }));
    }
  };

  return (
    <div
      data-testid="yamaha-rb30-rack"
      className="w-full bg-[#2e3238] text-[#f2f5f9] p-1 flex flex-col gap-1 select-none"
    >
      {/* ═══ PRODUCER SERIES RB30 RACK HEADER BAR ═══ */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2 py-[2px] bg-[#22252b] border border-[#3a3f48] rounded-[2px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-display font-extrabold tracking-[0.2em] text-[10.5px] text-[#f3f5f8] whitespace-nowrap">
            MAHAYA
          </span>
          <span className="px-1.5 py-0 text-[8px] font-mono font-bold bg-[#6d9ac8] text-[#08121e] rounded-[2px] tracking-wider whitespace-nowrap leading-tight">
            PERSONAL STUDIO SYSTEM · RB30 (1983)
          </span>
          <span className="hidden 2xl:inline text-[8.5px] font-mono text-[#c5ccd6] truncate">
            MM30 PORTABLE MIXER + MT44 4-TRACK + PB44 PATCHBAY
          </span>
        </div>
        <div className="flex items-center gap-2 text-[8.5px] font-mono tabular-nums text-[#cfd5df] whitespace-nowrap leading-none">
          <span>4.75 cm/s (1⅞ ips)</span>
          <span className="text-[#5a6270]">·</span>
          <span>CrO₂ 70 µs · BIAS 85 kHz</span>
          <span className="text-[#5a6270]">·</span>
          <span className={isFourTrack ? 'text-[#86efac] font-bold' : 'text-[#fde68a] font-bold'}>
            {isFourTrack ? 'SENSOR: 4-TRACK FOIL' : 'SENSOR: STEREO CASSETTE'}
          </span>
        </div>
      </div>

      {/* ═══ MAIN 2-COLUMN CONSOLE WORKSPACE (Proportionally aligned with CATE 144 / CATSAM 244 / FOXTEC 250) ═══ */}
      <div className="grid grid-cols-1 xl:grid-cols-[604px_1fr] gap-1 items-stretch">
        {/* ───────── LEFT ZONE (~604px): MM30 4-CHANNEL ANALOG MIXER STRIPS ───────── */}
        <section
          aria-label="MAHAYA MM30 4-Channel Analog Mixer"
          data-testid="yamaha-mm30-module"
          className="yamaha-metal-plate rounded-[3px] flex flex-col overflow-hidden"
        >
          {/* MM30 Faceplate Header */}
          <div className="px-2 py-[2px] bg-[#44484e] border-b-[2px] border-[#6d9ac8] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-baseline gap-1.5 min-w-0">
              <span className="font-display font-extrabold text-[12px] tracking-[0.2em] text-[#f4f7fb] leading-none">
                MM30
              </span>
              <span className="text-[7.5px] font-mono font-semibold text-[#d5dbe4] tracking-wider truncate leading-none">
                PORTABLE MIXER · 4 CHANNELS
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {hasCustomMm30PreOrEq && (
                <button
                  type="button"
                  aria-label="Restaurar módulos PRE y EQ originales"
                  onClick={() => {
                    if (onRestoreFactoryPreEq) {
                      onRestoreFactoryPreEq();
                    } else {
                      patchMm30((prev) => ({
                        ...prev,
                        channels: prev.channels.map((c) => ({
                          ...c,
                          preampModelId: 'yamaha-mt44',
                          eqModelId: 'yamaha-mt44',
                          trimDb: Math.max(0, Math.min(50, c.trimDb)),
                          toneDb: Math.max(-12, Math.min(12, c.toneDb)),
                          eqLowMidFreqHz: 250,
                          eqLowMidGainDb: 0,
                          eqMidHighFreqHz: 10000,
                          eqMidHighGainDb: Math.max(-12, Math.min(12, c.toneDb)),
                        })) as Mm30SessionState['channels'],
                      }));
                    }
                  }}
                  className="px-1.5 py-0 text-[8px] font-mono font-bold bg-[#2c3037] hover:bg-[#383d46] text-[#fde68a] border border-[#e66a17] rounded-[2px] cursor-pointer whitespace-nowrap"
                  title="Restaurar módulos PRE y EQ originales de fábrica del MM30 en los 4 canales"
                >
                  PRE/EQ fábrica
                </button>
              )}
              <span className="text-[8px] font-mono text-[#d5dbe4] hidden sm:inline">
                TAPE OUT 1–4 · -10 dB
              </span>
            </div>
          </div>

          {/* 4 Vertical MM30 Channel Strips */}
          <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-[#2d3239] flex-1">
            {mm30.channels.map((ch, idx) => {
              const isMicLine = ch.inputSource === 'mic-line';
              const isOverloaded = Boolean(telemetry.channelOverloadLeds[idx]);
              const resolvedPreamp = resolvePreampModuleConfig(
                ch.preampModelId ?? 'yamaha-mt44',
                YAMAHA_MM30_CONFIG.preamp
              );
              const resolvedEq = resolveEqualizerModuleConfig(
                ch.eqModelId ?? 'yamaha-mt44',
                YAMAHA_MM30_CONFIG.channelTone
              );
              const activePreampId = resolvedPreamp.modelId;
              const activeEqId = resolvedEq.modelId;
              const trimMaxDb = resolvedPreamp.config.trimRangeDb.value;
              const eqCfg = resolvedEq.config;
              const eqGainLimit = eqCfg.gainRangeDb.value;
              const eqTopo = eqCfg.topology ?? 'single-band-high-shelf';
              const isSingleTone = eqTopo === 'single-band-high-shelf';
              const isBaxandall = eqTopo === 'two-band-shelving';
              const isBassTreble = eqTopo === 'two-band-bass-treble';
              const isShelfPeak = eqTopo === 'two-band-shelf-peak';

              const inSlots = channelInputInsertSlotLists?.[idx] ?? [];
              const primaryInSlot: ProcessorRackSlotConfig = inSlots[0] ?? {
                id: `slot-ch${ch.channelNumber}-access`,
                label: `CH ${ch.channelNumber} · Insert Input`,
                processorType: 'bypass',
                bypassed: false,
                params: {},
              };
              const inHasProc = primaryInSlot.processorType !== 'bypass';
              const inDesc = getProcessorDescriptor(primaryInSlot.processorType);

              const rawPostEq = channelPostEqSlotLists?.[idx] ?? [];
              const postEqSlots: ProcessorRackSlotConfig[] = [
                rawPostEq[0] ?? {
                  id: `slot-ch${ch.channelNumber}-posteq-1`,
                  label: `CH ${ch.channelNumber} · Insert Post EQ 1`,
                  processorType: 'bypass',
                  bypassed: false,
                  params: {},
                },
                rawPostEq[1] ?? {
                  id: `slot-ch${ch.channelNumber}-posteq-2`,
                  label: `CH ${ch.channelNumber} · Insert Post EQ 2`,
                  processorType: 'bypass',
                  bypassed: false,
                  params: {},
                },
              ];

              const chSendA: YamahaChannelFxSendInfo = channelFxSends?.[idx]?.fxA ?? {
                gain: 0,
                insertTap: 'post-fx2',
              };
              const chSendB: YamahaChannelFxSendInfo = channelFxSends?.[idx]?.fxB ?? {
                gain: 0,
                insertTap: 'post-fx2',
              };
              const fxCount = channelFxCounts?.[idx] ?? 0;

              return (
                <div
                  key={ch.channelNumber}
                  data-testid={`mm30-channel-${ch.channelNumber}`}
                  className="px-1 py-[2px] flex flex-col items-center justify-between gap-[2px] bg-black/[0.06]"
                >
                  {/* Strip Header + FX & Overload LED */}
                  <div className="w-full flex items-center justify-between border-b border-black/35 pb-[1px]">
                    <span className="text-[9.5px] font-display font-bold tracking-wider text-[#f4f7fb] leading-none">
                      CH {ch.channelNumber}
                    </span>
                    <div className="flex items-center gap-1">
                      {onFocusChannelFx && (
                        <button
                          type="button"
                          onClick={() => onFocusChannelFx(idx)}
                          title={`Abrir Rack FX para Canal ${ch.channelNumber}`}
                          className="px-1 py-0 text-[6.5px] font-mono font-bold bg-[#2c3037] hover:bg-[#3a404a] text-[#eef2f7] border border-[#191c22] rounded-[2px] cursor-pointer leading-tight"
                        >
                          {fxCount > 0 ? `FX(${fxCount})` : 'FX'}
                        </button>
                      )}
                      <span
                        className={`px-1 text-[6.5px] font-mono font-bold rounded-[2px] border leading-tight ${
                          isOverloaded
                            ? 'bg-[#dc2626] text-white border-[#fca5a5]'
                            : 'bg-[#1a1d24] text-[#8d96a5] border-[#2c313b]'
                        }`}
                      >
                        OL
                      </span>
                    </div>
                  </div>

                  {/* MM30 Input Slide Switch: MIC | TAPE | OFF */}
                  <div className="w-full yamaha-slide-switch grid grid-cols-3 gap-[1px] p-[1px] rounded-[2px]">
                    {(['mic-line', 'tape', 'off'] as const).map((src) => {
                      const lbl = src === 'mic-line' ? 'MIC' : src === 'tape' ? 'TAPE' : 'OFF';
                      const active = ch.inputSource === src;
                      return (
                        <button
                          key={src}
                          type="button"
                          onClick={() =>
                            handleMm30ChannelUpdate(idx, {
                              inputSource: src as Mm30ChannelInputSource,
                            })
                          }
                          className={`py-0 text-[6.5px] font-mono font-bold rounded-[1px] cursor-pointer transition-colors leading-tight ${
                            active
                              ? src === 'off'
                                ? 'bg-[#475569] text-white'
                                : 'bg-[#6d9ac8] text-[#08121e]'
                              : 'text-[#b5becb] hover:text-white'
                          }`}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>

                  {/* Unified Physical Audio Input Channel Selector (all 4 MM30 channels) */}
                  {(() => {
                    const mCh = channels[idx];
                    const selectorModel = buildChannelInputSelectorModel({
                      audioInputDevices,
                      audioInputDeviceId: ch.audioInputDeviceId ?? mCh?.audioInputDeviceId,
                      audioInputChannel: ch.audioInputChannel ?? mCh?.audioInputChannel,
                      defaultChannelFallback: ch.channelNumber,
                      availablePhysicalInputs,
                      includeTestSynth: true,
                    });
                    const hasSig = (inputSignalLevels[idx] ?? 0) > 0.008;
                    return (
                      <div
                        className={`w-full flex items-center gap-[2px] border-b border-black/30 pb-[2px] ${
                          isMicLine ? '' : 'opacity-70'
                        }`}
                      >
                        <ChannelInputSignalDot
                          channelIndex={idx}
                          present={hasSig}
                          subscribeChannelInputSignal={subscribeChannelInputSignal}
                          activeTitle={`Señal activa en Canal ${ch.channelNumber}`}
                          idleTitle={`Sin señal física en Canal ${ch.channelNumber}`}
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          activeClassName="bg-[#22c55e]"
                          idleClassName="bg-[#2a313e]"
                        />
                        <select
                          aria-label={`Entrada de audio canal ${ch.channelNumber}`}
                          data-testid={`mm30-channel-${ch.channelNumber}-audio-input-select`}
                          value={selectorModel.selectedValue}
                          onPointerDown={onEnsureAudioDevices}
                          onMouseDown={onEnsureAudioDevices}
                          onFocus={onEnsureAudioDevices}
                          title={
                            selectorModel.activePhysicalDescriptor?.label ??
                            `Entrada física canal ${ch.channelNumber}`
                          }
                          onChange={(e) => {
                            const parsed = parseChannelInputSelectorValue(e.target.value);
                            if (!parsed) return;
                            handleMm30ChannelUpdate(idx, {
                              audioInputDeviceId: parsed.deviceId,
                              audioInputChannel: parsed.inputChannel,
                            });
                            onChannelAudioInputChange?.(idx, parsed.deviceId, parsed.inputChannel);
                          }}
                          className="case-select flex-1 min-w-0 px-0.5 py-0 text-[6px] font-mono cursor-pointer leading-tight truncate"
                        >
                          {selectorModel.options.map((opt) => (
                            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {selectorModel.isVirtual && onTriggerSynthNote ? (
                          <button
                            type="button"
                            onClick={() => onTriggerSynthNote(220 * Math.pow(1.12246, idx * 2))}
                            className="px-1 py-0 text-[6px] font-mono font-bold bg-[#6d9ac8] text-[#08121e] rounded-[1px] cursor-pointer shrink-0"
                            title="Disparar nota de prueba"
                          >
                            Nota
                          </button>
                        ) : !micConnected && onDetectAudioDevices && !selectorModel.isVirtual ? (
                          <button
                            type="button"
                            onClick={onDetectAudioDevices}
                            title="Detectar / Conectar placa de audio"
                            className="px-1 py-0 text-[6px] font-mono bg-[#2c3037] text-[#dce2eb] border border-[#191c22] rounded-[1px] cursor-pointer shrink-0"
                          >
                            Det.
                          </button>
                        ) : null}
                      </div>
                    );
                  })()}

                  {/* PREAMP MODULE SELECTOR + TRIM */}
                  <div className="w-full flex flex-col items-center gap-[1px] border-b border-black/30 pb-[2px]">
                    <div className="flex items-center gap-[2px] w-full">
                      <span className="text-[6px] font-mono font-bold text-[#d5dbe4] shrink-0">
                        PRE
                      </span>
                      <select
                        aria-label={`Preamplificador canal ${ch.channelNumber}`}
                        data-testid={`mm30-channel-${ch.channelNumber}-preamp-select`}
                        value={activePreampId}
                        onChange={(e) => {
                          const nextId = e.target.value as MachineId;
                          const nextPre = resolvePreampModuleConfig(nextId, YAMAHA_MM30_CONFIG.preamp);
                          handleMm30ChannelUpdate(idx, {
                            preampModelId: nextPre.modelId,
                            trimDb: Math.max(
                              0,
                              Math.min(nextPre.config.trimRangeDb.value, ch.trimDb)
                            ),
                          });
                        }}
                        title={`PRE ${resolvedPreamp.shortName} · CH ${ch.channelNumber}`}
                        className="case-select flex-1 min-w-0 px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight"
                      >
                        {preampCatalog.map((mod) => (
                          <option key={mod.modelId} value={mod.modelId}>
                            {mod.shortName} ({mod.releaseYear})
                          </option>
                        ))}
                      </select>
                    </div>
                    <RotaryKnob
                      label={`TRIM ${trimMaxDb}`}
                      value={Math.min(trimMaxDb, ch.trimDb)}
                      min={0}
                      max={trimMaxDb}
                      defaultValue={0}
                      step={1}
                      size="xs"
                      capColor="dark"
                      darkPanel
                      disabled={!isMicLine}
                      formatValue={(v) => `${Math.round(v)}dB`}
                      onChange={(v) => handleMm30ChannelUpdate(idx, { trimDb: v })}
                      onTouchChange={(touched) =>
                        onAutomationTouch?.(`ch:${ch.channelNumber}:trimDb`, touched)
                      }
                    />
                  </div>

                  {/* INSERT INPUT (POST-PRE, MONO) */}
                  <div className="w-full flex flex-col gap-[1px] border-b border-black/30 pb-[2px]">
                    <div className="flex items-center gap-[2px] w-full">
                      <span
                        title="INSERT INPUT mono individual (POST-PRE)"
                        className="text-[6px] font-mono font-bold text-[#d5dbe4] tracking-tight shrink-0"
                      >
                        INS
                      </span>
                      <select
                        aria-label={`Insert Input canal ${ch.channelNumber}`}
                        data-testid={`channel-${ch.channelNumber}-insert-select`}
                        data-bypass={!inHasProc || primaryInSlot.bypassed ? 'true' : 'false'}
                        value={primaryInSlot.processorType}
                        disabled={!onSelectChannelSlotProcessor}
                        onChange={(e) =>
                          onSelectChannelSlotProcessor?.(
                            idx,
                            primaryInSlot.id,
                            e.target.value as UniversalProcessorType
                          )
                        }
                        title="INSERT INPUT mono individual del canal (después de PRE y antes de EQ)"
                        className="case-select flex-1 min-w-0 px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight"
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
                      {inHasProc && onEditChannelInsertSlot && (
                        <button
                          type="button"
                          data-testid={`channel-${ch.channelNumber}-insert-edit-0`}
                          onClick={() => onEditChannelInsertSlot(idx, primaryInSlot.id)}
                          title={`Editar ${inDesc.name}`}
                          className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0"
                        >
                          Ed.
                        </button>
                      )}
                      {inHasProc && onToggleChannelInsertBypass && (
                        <button
                          type="button"
                          data-testid={`channel-${ch.channelNumber}-insert-input-bypass`}
                          onClick={() => onToggleChannelInsertBypass(primaryInSlot.id)}
                          className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[2px] cursor-pointer shrink-0 ${
                            primaryInSlot.bypassed
                              ? 'bg-[#2c3037] text-[#b4bcc8] border-[#1c2026]'
                              : 'bg-[#26a65b] text-[#f3fff8] border-[#166534]'
                          }`}
                        >
                          {primaryInSlot.bypassed ? 'BYP' : 'ON'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* EQ MODULE SELECTOR + ADAPTIVE CONTROLS */}
                  <div className="w-full flex flex-col items-center gap-[1px] border-b border-black/30 pb-[2px]">
                    <div className="flex items-center gap-[2px] w-full">
                      <span className="text-[6px] font-mono font-bold text-[#d5dbe4] shrink-0">
                        EQ
                      </span>
                      <select
                        aria-label={`Ecualizador canal ${ch.channelNumber}`}
                        data-testid={`mm30-channel-${ch.channelNumber}-eq-select`}
                        value={activeEqId}
                        onChange={(e) => {
                          const nextId = e.target.value as MachineId;
                          const nextResolved = resolveEqualizerModuleConfig(
                            nextId,
                            YAMAHA_MM30_CONFIG.channelTone
                          );
                          const nCfg = nextResolved.config;
                          const nLimit = nCfg.gainRangeDb.value;
                          const isFixed =
                            nCfg.topology === 'two-band-shelving' ||
                            nCfg.topology === 'two-band-bass-treble' ||
                            nCfg.topology === 'two-band-shelf-peak' ||
                            nCfg.topology === 'single-band-high-shelf';
                          const curHi = ch.eqMidHighGainDb ?? ch.toneDb;
                          const curLo = ch.eqLowMidGainDb ?? 0;
                          handleMm30ChannelUpdate(idx, {
                            eqModelId: nextResolved.modelId,
                            toneDb: Math.max(-12, Math.min(12, curHi)),
                            eqLowMidGainDb: Math.max(-nLimit, Math.min(nLimit, curLo)),
                            eqMidHighGainDb: Math.max(-nLimit, Math.min(nLimit, curHi)),
                            eqLowMidFreqHz: isFixed
                              ? nCfg.lowShelfCornerHz?.value ?? 100
                              : Math.max(
                                  nCfg.lowMidMinHz.value,
                                  Math.min(nCfg.lowMidMaxHz.value, ch.eqLowMidFreqHz ?? 250)
                                ),
                            eqMidHighFreqHz: isFixed
                              ? nCfg.highPeakCenterHz?.value ?? nCfg.highShelfCornerHz?.value ?? 10000
                              : Math.max(
                                  nCfg.midHighMinHz.value,
                                  Math.min(nCfg.midHighMaxHz.value, ch.eqMidHighFreqHz ?? 3000)
                                ),
                          });
                        }}
                        title={`Módulo EQ CH ${ch.channelNumber}: ${
                          isSingleTone
                            ? 'TONE 10k'
                            : isShelfPeak
                            ? '300Hz/4kHz'
                            : isBassTreble
                            ? 'BASS/TREBLE'
                            : isBaxandall
                            ? 'BAXANDALL'
                            : 'PARAMÉTRICO'
                        }`}
                        className="case-select flex-1 min-w-0 px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight"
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
                      <span className="text-[5.5px] font-mono font-bold text-[#9ec5eb] shrink-0 leading-none">
                        {isSingleTone
                          ? 'TONE'
                          : isShelfPeak
                          ? '300/4k'
                          : isBassTreble
                          ? 'B/T'
                          : isBaxandall
                          ? 'BAX'
                          : 'PAR'}
                      </span>
                    </div>

                    {isSingleTone ? (
                      <RotaryKnob
                        label="TONE 10k"
                        value={ch.toneDb}
                        min={-12}
                        max={12}
                        defaultValue={0}
                        step={0.5}
                        size="xs"
                        capColor="dark"
                        centerDetent
                        darkPanel
                        formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`}
                        onChange={(v) =>
                          handleMm30ChannelUpdate(idx, { toneDb: v, eqMidHighGainDb: v })
                        }
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`ch:${ch.channelNumber}:eqMidHighGainDb`, touched)
                        }
                      />
                    ) : isShelfPeak || isBaxandall || isBassTreble ? (
                      <div className="grid grid-cols-2 gap-0.5 place-items-center w-full">
                        <RotaryKnob
                          label={isShelfPeak ? 'HIGH 4k' : 'TREBLE 10k'}
                          value={Math.max(
                            -eqGainLimit,
                            Math.min(eqGainLimit, ch.eqMidHighGainDb ?? ch.toneDb)
                          )}
                          min={-eqGainLimit}
                          max={eqGainLimit}
                          defaultValue={0}
                          step={0.5}
                          size="xs"
                          capColor="dark"
                          centerDetent
                          darkPanel
                          formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`}
                          onChange={(v) =>
                            handleMm30ChannelUpdate(idx, {
                              eqMidHighGainDb: v,
                              toneDb: Math.max(-12, Math.min(12, v)),
                            })
                          }
                          onTouchChange={(touched) =>
                            onAutomationTouch?.(`ch:${ch.channelNumber}:eqMidHighGainDb`, touched)
                          }
                        />
                        <RotaryKnob
                          label={isShelfPeak ? 'LOW 300' : 'BASS 100'}
                          value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqLowMidGainDb ?? 0))}
                          min={-eqGainLimit}
                          max={eqGainLimit}
                          defaultValue={0}
                          step={0.5}
                          size="xs"
                          capColor="dark"
                          centerDetent
                          darkPanel
                          formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`}
                          onChange={(v) => handleMm30ChannelUpdate(idx, { eqLowMidGainDb: v })}
                          onTouchChange={(touched) =>
                            onAutomationTouch?.(`ch:${ch.channelNumber}:eqLowMidGainDb`, touched)
                          }
                        />
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-0.5 place-items-center w-full">
                        <RotaryKnob
                          label="HI FREQ"
                          value={Math.max(
                            eqCfg.midHighMinHz.value,
                            Math.min(eqCfg.midHighMaxHz.value, ch.eqMidHighFreqHz ?? 3000)
                          )}
                          min={eqCfg.midHighMinHz.value}
                          max={eqCfg.midHighMaxHz.value}
                          defaultValue={3000}
                          step={50}
                          size="xs"
                          capColor="blue"
                          darkPanel
                          formatValue={(v) =>
                            v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}Hz`
                          }
                          onChange={(v) => handleMm30ChannelUpdate(idx, { eqMidHighFreqHz: v })}
                          onTouchChange={(touched) =>
                            onAutomationTouch?.(`ch:${ch.channelNumber}:eqMidHighFreqHz`, touched)
                          }
                        />
                        <RotaryKnob
                          label={`HI ±${eqGainLimit}`}
                          value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqMidHighGainDb ?? 0))}
                          min={-eqGainLimit}
                          max={eqGainLimit}
                          defaultValue={0}
                          step={0.5}
                          size="xs"
                          capColor="amber"
                          centerDetent
                          darkPanel
                          formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`}
                          onChange={(v) => handleMm30ChannelUpdate(idx, { eqMidHighGainDb: v })}
                          onTouchChange={(touched) =>
                            onAutomationTouch?.(`ch:${ch.channelNumber}:eqMidHighGainDb`, touched)
                          }
                        />
                        <RotaryKnob
                          label="LO FREQ"
                          value={Math.max(
                            eqCfg.lowMidMinHz.value,
                            Math.min(eqCfg.lowMidMaxHz.value, ch.eqLowMidFreqHz ?? 250)
                          )}
                          min={eqCfg.lowMidMinHz.value}
                          max={eqCfg.lowMidMaxHz.value}
                          defaultValue={250}
                          step={10}
                          size="xs"
                          capColor="blue"
                          darkPanel
                          formatValue={(v) =>
                            v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`
                          }
                          onChange={(v) => handleMm30ChannelUpdate(idx, { eqLowMidFreqHz: v })}
                          onTouchChange={(touched) =>
                            onAutomationTouch?.(`ch:${ch.channelNumber}:eqLowMidFreqHz`, touched)
                          }
                        />
                        <RotaryKnob
                          label={`LO ±${eqGainLimit}`}
                          value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqLowMidGainDb ?? 0))}
                          min={-eqGainLimit}
                          max={eqGainLimit}
                          defaultValue={0}
                          step={0.5}
                          size="xs"
                          capColor="amber"
                          centerDetent
                          darkPanel
                          formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`}
                          onChange={(v) => handleMm30ChannelUpdate(idx, { eqLowMidGainDb: v })}
                          onTouchChange={(touched) =>
                            onAutomationTouch?.(`ch:${ch.channelNumber}:eqLowMidGainDb`, touched)
                          }
                        />
                      </div>
                    )}
                  </div>

                  {/* INSERT POST EQ 1 & 2 (MONO) */}
                  <div className="w-full grid grid-cols-[1fr_auto] items-center gap-[2px] border-b border-black/30 pb-[1px]">
                    <span className="sr-only">INS POST EQ 1/2</span>
                    <div className="flex flex-col gap-[1px] min-w-0">
                      {postEqSlots.map((slot, sIdx) => {
                        const slotNum = sIdx + 1;
                        const hasProc = slot.processorType !== 'bypass';
                        const desc = getProcessorDescriptor(slot.processorType);
                        return (
                          <div key={slot.id} className="flex items-center gap-[2px] w-full">
                            <span className="text-[6px] font-mono font-bold text-[#d5dbe4] w-2 text-center shrink-0">
                              {slotNum}
                            </span>
                            <select
                              aria-label={`Insert Post EQ ${slotNum} canal ${ch.channelNumber}`}
                              data-testid={`channel-${ch.channelNumber}-posteq-${slotNum}-select`}
                              data-bypass={!hasProc || slot.bypassed ? 'true' : 'false'}
                              value={slot.processorType}
                              disabled={!onSelectChannelSlotProcessor}
                              onChange={(e) =>
                                onSelectChannelSlotProcessor?.(
                                  idx,
                                  slot.id,
                                  e.target.value as UniversalProcessorType
                                )
                              }
                              className="case-select flex-1 min-w-0 px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight"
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
                            {hasProc && onEditChannelInsertSlot && (
                              <button
                                type="button"
                                data-testid={`channel-${ch.channelNumber}-posteq-${slotNum}-edit`}
                                onClick={() => onEditChannelInsertSlot(idx, slot.id)}
                                title={`Editar ${desc.name}`}
                                className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0"
                              >
                                Ed.
                              </button>
                            )}
                            {hasProc && onToggleChannelInsertBypass && (
                              <button
                                type="button"
                                data-testid={`channel-${ch.channelNumber}-posteq-${slotNum}-bypass`}
                                onClick={() => onToggleChannelInsertBypass(slot.id)}
                                className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[2px] cursor-pointer shrink-0 ${
                                  slot.bypassed
                                    ? 'bg-[#2c3037] text-[#b4bcc8] border-[#1c2026]'
                                    : 'bg-[#26a65b] text-[#f3fff8] border-[#166534]'
                                }`}
                              >
                                {slot.bypassed ? 'BYP' : 'ON'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {onSwapChannelPostEqInserts && (
                      <button
                        type="button"
                        data-testid={`channel-${ch.channelNumber}-posteq-swap-btn`}
                        onClick={() => onSwapChannelPostEqInserts(idx)}
                        title="Intercambiar orden INSERT POST EQ 1 ↔ 2"
                        className="case-drawn-btn px-1 py-0.5 text-[5.5px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                      >
                        1⇄2
                      </button>
                    )}
                  </div>

                  {/* ENVÍOS UNIVERSALES FX A / FX B */}
                  <div className="w-full flex flex-col gap-[1px] border-b border-black/30 pb-[1px]">
                    <span className="sr-only">ENVÍOS FX A / FX B</span>
                    <div className="grid grid-cols-2 gap-1 w-full">
                      {(
                        [
                          {
                            busId: 'fx-bus-1' as const,
                            label: 'FX A',
                            testKey: 'fxa',
                            send: chSendA,
                            cap: 'amber' as const,
                          },
                          {
                            busId: 'fx-bus-2' as const,
                            label: 'FX B',
                            testKey: 'fxb',
                            send: chSendB,
                            cap: 'blue' as const,
                          },
                        ] as const
                      ).map((item) => {
                        const tapVal: 'pre-insert' | 'post-fx1' | 'post-fx2' =
                          item.send.insertTap === 'pre-insert'
                            ? 'pre-insert'
                            : item.send.insertTap === 'post-fx1'
                            ? 'post-fx1'
                            : 'post-fx2';
                        return (
                          <div key={item.busId} className="flex flex-col items-center gap-[1px]">
                            <RotaryKnob
                              label={item.label}
                              value={item.send.gain}
                              min={0}
                              max={1.2}
                              defaultValue={0}
                              step={0.02}
                              size="xs"
                              capColor={item.cap}
                              darkPanel
                              formatValue={(v) => `${Math.round(v * 100)}%`}
                              onChange={(v) =>
                                onChannelFxSendChange?.(idx, item.busId, { gain: v })
                              }
                              onTouchChange={(touched) =>
                                onAutomationTouch?.(
                                  `ch:${ch.channelNumber}:${
                                    item.busId === 'fx-bus-1' ? 'fxSendA' : 'fxSendB'
                                  }`,
                                  touched
                                )
                              }
                            />
                            <select
                              aria-label={`Toma ${item.label} canal ${ch.channelNumber}`}
                              data-testid={`channel-${ch.channelNumber}-${item.testKey}-tap-select`}
                              value={tapVal}
                              disabled={!onChannelFxSendChange}
                              onChange={(e) =>
                                onChannelFxSendChange?.(idx, item.busId, {
                                  insertTap: e.target.value as SendInsertTap,
                                })
                              }
                              className="case-select w-full px-0.5 py-0 text-[6px] font-mono text-center cursor-pointer leading-tight"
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

                  {/* MM30 Native ECHO + PAN */}
                  <div className="flex items-center justify-center gap-1">
                    <RotaryKnob
                      label="ECHO"
                      value={ch.echoSend}
                      min={0}
                      max={1}
                      defaultValue={0}
                      step={0.01}
                      size="xs"
                      capColor="dark"
                      darkPanel
                      formatValue={(v) => (v * 10).toFixed(0)}
                      onChange={(v) => handleMm30ChannelUpdate(idx, { echoSend: v })}
                      onTouchChange={(touched) =>
                        onAutomationTouch?.(`ch:${ch.channelNumber}:auxGain`, touched)
                      }
                    />
                    <RotaryKnob
                      label="PAN"
                      value={ch.pan}
                      min={-1}
                      max={1}
                      defaultValue={0}
                      step={0.05}
                      size="xs"
                      capColor="dark"
                      centerDetent
                      darkPanel
                      formatValue={(v) =>
                        Math.abs(v) < 0.04
                          ? 'C'
                          : v < 0
                          ? `L${Math.round(-v * 10)}`
                          : `R${Math.round(v * 10)}`
                      }
                      onChange={(v) => handleMm30ChannelUpdate(idx, { pan: v })}
                      onTouchChange={(touched) =>
                        onAutomationTouch?.(`ch:${ch.channelNumber}:pan`, touched)
                      }
                    />
                  </div>

                  {/* Powder-Blue MM30 Channel Fader */}
                  <div className="w-full flex items-start justify-center">
                    <div className="w-full max-w-[68px]">
                      <LinearFader
                        label={`CH ${ch.channelNumber}`}
                        value={ch.fader}
                        defaultValue={0.75}
                        compact
                        onChange={(v) => handleMm30ChannelUpdate(idx, { fader: v })}
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`ch:${ch.channelNumber}:fader`, touched)
                        }
                      />
                    </div>
                  </div>

                  {/* MUTE */}
                  <button
                    type="button"
                    onClick={() => handleMm30ChannelUpdate(idx, { mute: !ch.mute })}
                    className={`w-full py-[1px] text-[7.5px] font-mono font-bold border rounded-[2px] cursor-pointer leading-tight ${
                      ch.mute
                        ? 'bg-[#b91c1c] text-white border-[#fca5a5]'
                        : 'yamaha-tactile-key text-[#d5dbe4]'
                    }`}
                  >
                    {ch.mute ? 'MUTED' : 'MUTE'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* ───────── RIGHT ZONE (1fr): MM30 MASTER/GEQ/ECHO + MT44 DECK + PB44 PATCHBAY ───────── */}
        <div className="flex flex-col gap-1 min-w-0 justify-between">
          {/* 1. MM30 MASTER, PEAK LEVEL, 7-BAND GRAPHIC EQ & ANALOG BBD ECHO */}
          <section
            aria-label="MAHAYA MM30 Master, Equalizer y BBD Echo"
            className="yamaha-metal-plate rounded-[3px] flex flex-col overflow-hidden"
          >
            {/* Top Smoked-Glass Peak Meter Bar + MM30 Right Title */}
            <div className="px-2 py-[2px] bg-[#44484e] border-b border-[#2a2e35] grid grid-cols-1 md:grid-cols-[auto_1fr] items-center gap-2">
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                <span className="font-display font-bold text-[9.5px] tracking-[0.14em] text-[#f4f7fb]">
                  MM30 MASTER SECTION
                </span>
                <span className="text-[7px] font-mono text-[#d5dbe4] hidden 2xl:inline">
                  LINE OUT L/R · STEREO OUT
                </span>
              </div>
              <YamahaPeakLevelStrip
                initialMeters={telemetry.masterMeters}
                subscribeLiveTelemetry={subscribeLiveTelemetry}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-[0.9fr_1.35fr_0.9fr] divide-y md:divide-y-0 md:divide-x divide-[#2d3239]">
              {/* Analog BBD Echo (MN3008 / MN3101 / NE571N) */}
              <div
                data-testid="mm30-bbd-echo-section"
                className="p-1 flex flex-col justify-between gap-[2px] bg-black/[0.06]"
              >
                <div className="flex items-center justify-between border-b border-black/35 pb-[1px]">
                  <div className="flex items-baseline gap-1 leading-tight min-w-0">
                    <span className="text-[8.5px] font-display font-bold text-[#f4f7fb] tracking-wider shrink-0">
                      BBD ECHO
                    </span>
                    <span className="text-[6px] font-mono text-[#d5dbe4] truncate">
                      MN3008 · MN3101 · NE571N
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="mm30-bbd-toggle"
                    onClick={() =>
                      patchMm30((prev) => ({
                        ...prev,
                        echo: { ...prev.echo, enabled: !prev.echo.enabled },
                      }))
                    }
                    className={`px-2 py-0.5 text-[8px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                      mm30.echo.enabled
                        ? 'bg-[#26a65b] text-white border-[#86efac]'
                        : 'yamaha-tactile-key text-[#d5dbe4]'
                    }`}
                  >
                    {mm30.echo.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-0.5 place-items-center py-0.5">
                  <RotaryKnob
                    label="TIME"
                    value={mm30.echo.time}
                    min={0}
                    max={1}
                    defaultValue={0.45}
                    step={0.01}
                    size="xs"
                    capColor="dark"
                    darkPanel
                    formatValue={() => `${bbdReadout.delayMs.toFixed(0)}ms`}
                    onChange={(v) =>
                      patchMm30((prev) => ({ ...prev, echo: { ...prev.echo, time: v } }))
                    }
                    onTouchChange={(touched) => onAutomationTouch?.('master:echoTime', touched)}
                  />
                  <RotaryKnob
                    label="REPEAT"
                    value={mm30.echo.repeat}
                    min={0}
                    max={1}
                    defaultValue={0.35}
                    step={0.01}
                    size="xs"
                    capColor={mm30.echo.repeat >= 0.85 ? 'red' : 'dark'}
                    darkPanel
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) =>
                      patchMm30((prev) => ({ ...prev, echo: { ...prev.echo, repeat: v } }))
                    }
                    onTouchChange={(touched) => onAutomationTouch?.('master:echoRepeat', touched)}
                  />
                  <RotaryKnob
                    label="LEVEL"
                    value={mm30.echo.level}
                    min={0}
                    max={1}
                    defaultValue={0.5}
                    step={0.01}
                    size="xs"
                    capColor="green"
                    darkPanel
                    formatValue={(v) => (v * 10).toFixed(1)}
                    onChange={(v) =>
                      patchMm30((prev) => ({ ...prev, echo: { ...prev.echo, level: v } }))
                    }
                    onTouchChange={(touched) => onAutomationTouch?.('master:echoLevel', touched)}
                  />
                </div>

                <div className="yamaha-dark-bay rounded-[2px] px-1.5 py-[2px] flex items-center justify-between text-[7px] font-mono tabular-nums">
                  <span className="text-[#9aa3b2]">
                    T=<strong className="text-[#f4f7fb]">{bbdReadout.delayMs.toFixed(1)}ms</strong>
                  </span>
                  <span className="text-[#9aa3b2]">
                    f<sub>clk</sub>=
                    <strong className="text-[#f4f7fb]">{bbdReadout.clockKhz.toFixed(1)}kHz</strong>
                  </span>
                  {mm30.echo.repeat >= 0.85 && (
                    <span className="text-[#f97316] font-bold">OSC</span>
                  )}
                </div>
              </div>

              {/* 7-Band Stereo Graphic Equalizer */}
              <div
                data-testid="mm30-graphic-eq-section"
                className="p-1 flex flex-col justify-between gap-[2px] bg-black/[0.06]"
              >
                <div className="flex items-center justify-between border-b border-black/35 pb-[1px]">
                  <span className="text-[8.5px] font-display font-bold text-[#f4f7fb] tracking-wider">
                    GRAPHIC EQUALIZER (±12 dB)
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        patchMm30((prev) => ({
                          ...prev,
                          graphicEqBandsDb: [0, 0, 0, 0, 0, 0, 0],
                        }))
                      }
                      className="yamaha-tactile-key px-1.5 py-0 text-[7px] font-mono font-bold cursor-pointer"
                    >
                      FLAT
                    </button>
                    <button
                      type="button"
                      data-testid="mm30-eq-toggle"
                      onClick={() =>
                        patchMm30((prev) => ({
                          ...prev,
                          graphicEqEnabled: !prev.graphicEqEnabled,
                        }))
                      }
                      className={`px-1.5 py-0 text-[7px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                        mm30.graphicEqEnabled
                          ? 'bg-[#6d9ac8] text-[#08121e] border-[#9ec5eb]'
                          : 'yamaha-tactile-key text-[#cbd5e1]'
                      }`}
                    >
                      {mm30.graphicEqEnabled ? 'EQ ON' : 'BYPASS'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-0.5 items-end">
                  {MM30_GRAPHIC_EQ_FREQUENCIES_HZ.map((freq, bandIdx) => {
                    const dbVal = mm30.graphicEqBandsDb[bandIdx] ?? 0;
                    return (
                      <YamahaVerticalBankFader
                        key={freq}
                        label={GRAPHIC_EQ_LABELS[bandIdx]}
                        ariaLabel={`Graphic EQ ${GRAPHIC_EQ_LABELS[bandIdx]} Hz`}
                        value={dbVal}
                        min={-12}
                        max={12}
                        step={1}
                        defaultValue={0}
                        displayText={dbVal > 0 ? `+${dbVal.toFixed(0)}` : dbVal.toFixed(0)}
                        onChange={(v) => {
                          patchMm30((prev) => {
                            const nextBands = [
                              ...prev.graphicEqBandsDb,
                            ] as Mm30SessionState['graphicEqBandsDb'];
                            nextBands[bandIdx] = v;
                            return { ...prev, graphicEqBandsDb: nextBands };
                          });
                        }}
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`master:graphicEqBand:${bandIdx}`, touched)
                        }
                      />
                    );
                  })}
                </div>
              </div>

              {/* Master Fader (Powder-Blue) + MasterOutputLedMeter + Aux In + Phones */}
              <div className="p-1 flex items-center justify-around gap-1 bg-black/[0.06]">
                <MasterOutputLedMeter
                  initialMeters={telemetry.masterMeters}
                  initialPreFaderMeters={telemetry.masterPreFaderMeters}
                  subscribeLiveTelemetry={subscribeLiveTelemetry}
                  darkPanel
                />
                <div className="w-[54px] shrink-0">
                  <LinearFader
                    label="MASTER"
                    value={mm30.masterFader}
                    defaultValue={0.75}
                    variant="master"
                    compact
                    onChange={(v) => patchMm30((prev) => ({ ...prev, masterFader: v }))}
                    onTouchChange={(touched) => onAutomationTouch?.('master:fader', touched)}
                  />
                </div>
                <div className="flex flex-col items-center justify-center gap-1">
                  <RotaryKnob
                    label="AUX IN"
                    value={mm30.auxInLevel}
                    min={0}
                    max={1}
                    defaultValue={0.75}
                    step={0.01}
                    size="xs"
                    capColor="blue"
                    darkPanel
                    formatValue={(v) => (v * 10).toFixed(1)}
                    onChange={(v) => patchMm30((prev) => ({ ...prev, auxInLevel: v }))}
                    onTouchChange={(touched) =>
                      onAutomationTouch?.('master:mm30AuxInLevel', touched)
                    }
                  />
                  <RotaryKnob
                    label="PHONES"
                    value={mm30.phonesLevel}
                    min={0}
                    max={1}
                    defaultValue={0.7}
                    step={0.01}
                    size="xs"
                    capColor="dark"
                    darkPanel
                    formatValue={(v) => (v * 10).toFixed(1)}
                    onChange={(v) => {
                      patchMm30((prev) => ({ ...prev, phonesLevel: v }));
                      onSetPhonesLevel(v);
                    }}
                    onTouchChange={(touched) => onAutomationTouch?.('master:phonesLevel', touched)}
                  />
                </div>
              </div>
            </div>
          </section>

          {/* 2. MAHAYA MT44 MULTITRACK CASSETTE RECORDER */}
          <section
            aria-label="MAHAYA MT44 Multitrack Cassette Recorder"
            data-testid="yamaha-mt44-module"
            className="yamaha-metal-plate-dark rounded-[3px] flex flex-col overflow-hidden"
          >
            {/* MT44 Faceplate Header */}
            <div className="px-2 py-[2px] bg-[#3a3e45] border-b-[2px] border-[#e66a17] flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span className="font-display font-extrabold text-[11px] tracking-[0.18em] text-[#f4f7fb] leading-none">
                  MT44
                </span>
                <span className="text-[7.5px] font-mono text-[#d5dbe4] uppercase truncate leading-none">
                  Multitrack Cassette Recorder · CM270A · Dolby B·C NR
                </span>
              </div>
              <button
                type="button"
                data-testid="mt44-optical-sensor-toggle"
                onClick={() =>
                  patchMt44((prev) => ({ ...prev, hasReflectiveFoil: !prev.hasReflectiveFoil }))
                }
                className={`px-1.5 py-0 text-[7.5px] font-mono font-bold border rounded-[2px] cursor-pointer transition-colors whitespace-nowrap leading-tight ${
                  isFourTrack
                    ? 'bg-[#123320] border-[#22c55e] text-[#86efac]'
                    : 'bg-[#3b290d] border-[#f59e0b] text-[#fde68a]'
                }`}
                title="Sensor óptico de lámina reflectante del MT44: alterna entre cassette 4 pistas y cassette estéreo convencional"
              >
                {isFourTrack ? '4-TRACK (FOIL)' : 'STEREO CASSETTE'}
              </button>
            </div>

            <div className="p-1 grid grid-cols-1 md:grid-cols-[1.2fr_1.05fr_0.95fr] gap-1 items-stretch">
              {/* LEFT: 4-Track Smoked-Glass Peak Meter + PLAY/REC + REC LEVEL + DOLBY B/C */}
              <div className="flex flex-col justify-between gap-1 bg-black/15 border border-black/35 rounded-[2px] p-1">
                {/* Dark Acrylic 4-Track LED Peak Meter Window */}
                <div className="yamaha-dark-bay rounded-[2px] px-1.5 py-[2px] flex items-stretch gap-1.5">
                  <div className="flex flex-col justify-between text-[6px] font-mono text-[#9aa3b2] leading-none py-[2px] text-right w-4 shrink-0">
                    <span className="text-[#f87171] font-bold">+6</span>
                    <span className="text-[#f87171]">+3</span>
                    <span className="text-[#f8fafc]">0</span>
                    <span>-3</span>
                    <span>-6</span>
                    <span>-10</span>
                    <span>-20</span>
                  </div>
                  <div className="flex-1 grid grid-cols-4 gap-1">
                    {mt44.tracks.map((tr, i) => {
                      const idx = i as Mt44TrackIndex;
                      const trkDb = vuToDbApprox(telemetry.trackLevels[idx] ?? 0);
                      return (
                        <div key={tr.trackNumber} className="flex flex-col items-center gap-[2px]">
                          <FastLedBargraph label={`LED ${tr.trackNumber}`} db={trkDb} />
                          <span className="text-[7px] font-mono font-bold text-[#d5dbe4] leading-none">
                            {tr.trackNumber}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 4 Track Strips: PLAY/REC + REC LEVEL + DOLBY NR */}
                <div className="grid grid-cols-4 gap-1">
                  {mt44.tracks.map((tr, i) => {
                    const idx = i as Mt44TrackIndex;
                    const activeInFmt = isFourTrack || idx < 2;
                    const isRec = tr.mode === 'rec' && activeInFmt;

                    return (
                      <div
                        key={tr.trackNumber}
                        data-testid={`mt44-track-${tr.trackNumber}`}
                        className={`flex flex-col items-center gap-1 ${
                          activeInFmt ? '' : 'opacity-50'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={!activeInFmt}
                          data-testid={`mt44-track-${tr.trackNumber}-mode`}
                          onClick={() => handleTrackModeToggle(idx)}
                          className={`w-full py-[2px] px-0.5 text-[7.5px] font-mono font-bold border rounded-[2px] cursor-pointer disabled:cursor-not-allowed flex items-center justify-center gap-1 ${
                            !activeInFmt
                              ? 'bg-[#22252b] text-[#78808e] border-[#313640]'
                              : isRec
                              ? 'bg-[#b91c1c] text-white border-[#fca5a5]'
                              : 'bg-[#174e2c] text-[#d1fae5] border-[#22c55e]'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              !activeInFmt
                                ? 'bg-[#475569]'
                                : isRec
                                ? 'bg-[#fca5a5]'
                                : 'bg-[#4ade80]'
                            }`}
                          />
                          {!activeInFmt ? 'OFF' : isRec ? 'REC' : 'PLAY'}
                        </button>

                        <RotaryKnob
                          label="REC LVL"
                          value={tr.recLevel}
                          min={0}
                          max={1}
                          defaultValue={0.75}
                          step={0.01}
                          size="xs"
                          capColor="dark"
                          darkPanel
                          disabled={!activeInFmt}
                          formatValue={(v) => (v * 10).toFixed(1)}
                          onChange={(v) => handleTrackRecLevel(idx, v)}
                        />

                        <div className="w-full grid grid-cols-3 gap-[1.5px]">
                          {(['off', 'dolby-b', 'dolby-c'] as const).map((mode) => {
                            const label = mode === 'off' ? 'OFF' : mode === 'dolby-b' ? 'B' : 'C';
                            const selected = tr.dolbyMode === mode;
                            return (
                              <button
                                key={mode}
                                type="button"
                                disabled={!activeInFmt}
                                data-testid={`mt44-track-${tr.trackNumber}-dolby-${label.toLowerCase()}`}
                                onClick={() => handleTrackDolby(idx, mode)}
                                className={`py-[1px] text-[7px] font-mono font-bold border rounded-[1px] cursor-pointer ${
                                  selected
                                    ? mode === 'off'
                                      ? 'bg-[#475569] text-white border-[#94a3b8]'
                                      : 'bg-[#e66a17] text-[#140a03] border-[#fdba74]'
                                    : 'bg-[#22262e] text-[#a5afbe] border-[#313744]'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* CENTER: MT44 Smoked-Acrylic Cassette Window + Pitch Control */}
              <div className="flex flex-col justify-between gap-1">
                <YamahaCassetteWindow
                  cassette={primaryCassette}
                  positionMeters={transport.positionMeters}
                  transportState={transport.state}
                  isFourTrack={isFourTrack}
                  onDoorClick={onOpenCassetteDialog}
                />

                {/* PITCH ±10% Control */}
                <div className="yamaha-dark-bay rounded-[2px] px-1.5 py-[2px] flex items-center gap-1.5">
                  <span className="text-[7px] font-mono font-bold text-[#d5dbe4] shrink-0">
                    PITCH
                  </span>
                  <input
                    type="range"
                    aria-label="MT44 Pitch Control"
                    min={-10}
                    max={10}
                    step={0.5}
                    disabled={pitchLockedByStereoRecord}
                    value={Number((mt44.requestedPitchFraction * 100).toFixed(1))}
                    onChange={(e) => {
                      const frac = Number(e.target.value) / 100;
                      patchMt44((prev) => ({ ...prev, requestedPitchFraction: frac }));
                      onSetPitch(frac);
                    }}
                    className="flex-1 min-w-0 accent-[#e66a17] cursor-pointer disabled:opacity-40 h-2.5"
                  />
                  <span
                    className={`text-[7px] font-mono tabular-nums font-bold shrink-0 ${
                      pitchLockedByStereoRecord ? 'text-[#f59e0b]' : 'text-[#f4f7fb]'
                    }`}
                  >
                    {pitchLockedByStereoRecord
                      ? 'LOCKED'
                      : `${mt44.requestedPitchFraction >= 0 ? '+' : ''}${(
                          mt44.requestedPitchFraction * 100
                        ).toFixed(1)}%`}
                  </span>
                </div>
              </div>

              {/* RIGHT: Drum Counter Bay + Diamond Feather-Touch Transport Pad */}
              <div className="flex flex-col justify-between gap-1">
                {/* Counter + Zero Play / Zero Stop Bay */}
                <div className="yamaha-dark-bay rounded-[2px] p-1 flex flex-col gap-[2px]">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1">
                      <span className="text-[6.5px] font-mono text-[#9aa3b2] uppercase">COUNTER</span>
                      <div
                        data-testid="mt44-mechanical-counter"
                        className="yamaha-drum-counter px-1.5 py-[1px] rounded-[2px] font-mono tabular-nums text-[13px] font-bold tracking-[0.2em] text-[#f8fafc] leading-none"
                      >
                        {counterDigits}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onResetCounter}
                      className="yamaha-tactile-key px-1.5 py-0 text-[7px] font-mono font-bold uppercase cursor-pointer"
                    >
                      RESET
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        const nextMode = mt44.zeroReturnMode === 'stop' ? 'play' : 'stop';
                        patchMt44((prev) => ({ ...prev, zeroReturnMode: nextMode }));
                        onSetZeroReturnMode(nextMode);
                      }}
                      className="yamaha-tactile-key py-[1px] text-[7px] font-mono font-bold cursor-pointer"
                    >
                      {mt44.zeroReturnMode === 'play' ? 'ZERO PLAY' : 'ZERO STOP'}
                    </button>
                    <button
                      type="button"
                      onClick={onZeroReturn}
                      className="yamaha-tactile-key py-[1px] text-[7px] font-mono font-bold cursor-pointer"
                    >
                      RTZ
                    </button>
                  </div>
                </div>

                {/* Signature MT44 Cross/Diamond Feather-Touch Transport Pad + REC/PAUSE & REC MUTE */}
                <div className="yamaha-dark-bay rounded-[2px] p-1 grid grid-cols-[1.25fr_0.85fr] gap-1 items-stretch flex-1">
                  {/* Black Square Cross Transport Pad */}
                  <div className="bg-[#0b0d11] border border-[#2a303b] rounded-[2px] p-1 grid grid-cols-3 grid-rows-3 gap-[2px]">
                    <div />
                    <button
                      type="button"
                      onClick={onPlay}
                      className={`rounded-[2px] text-[8px] font-mono font-bold cursor-pointer flex items-center justify-center ${
                        transport.state === 'PLAY'
                          ? 'bg-[#16a34a] text-white shadow-[0_0_6px_rgba(22,163,74,0.7)]'
                          : 'bg-[#1b2029] hover:bg-[#272e3a] text-[#e2e8f0]'
                      }`}
                      title="PLAY"
                    >
                      ▶ PLAY
                    </button>
                    <div />

                    <button
                      type="button"
                      onClick={onRewind}
                      className={`rounded-[2px] text-[8px] font-mono font-bold cursor-pointer flex items-center justify-center ${
                        transport.state === 'REWIND'
                          ? 'bg-[#e66a17] text-[#140a03]'
                          : 'bg-[#1b2029] hover:bg-[#272e3a] text-[#e2e8f0]'
                      }`}
                      title="REWIND"
                    >
                      ◀◀ REW
                    </button>
                    <div className="flex items-center justify-center">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#3a4252]" />
                    </div>
                    <button
                      type="button"
                      onClick={onFastForward}
                      className={`rounded-[2px] text-[8px] font-mono font-bold cursor-pointer flex items-center justify-center ${
                        transport.state === 'FAST_FORWARD'
                          ? 'bg-[#e66a17] text-[#140a03]'
                          : 'bg-[#1b2029] hover:bg-[#272e3a] text-[#e2e8f0]'
                      }`}
                      title="FAST FORWARD"
                    >
                      FF ▶▶
                    </button>

                    <div />
                    <button
                      type="button"
                      onClick={onStop}
                      className={`rounded-[2px] text-[8px] font-mono font-bold cursor-pointer flex items-center justify-center ${
                        transport.state === 'STOP'
                          ? 'bg-[#475569] text-white'
                          : 'bg-[#1b2029] hover:bg-[#272e3a] text-[#e2e8f0]'
                      }`}
                      title="STOP"
                    >
                      ■ STOP
                    </button>
                    <div />
                  </div>

                  {/* Right Side Keys: REC / PAUSE, REC, REC MUTE */}
                  <div className="flex flex-col justify-between gap-1">
                    <button
                      type="button"
                      onClick={onPause}
                      className={`flex-1 py-1 text-[7.5px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                        transport.state === 'PAUSE' || transport.state === 'RECORD_PAUSE'
                          ? 'bg-[#d97706] text-[#140a03] border-[#fbbf24]'
                          : 'yamaha-tactile-key text-[#e2e8f0]'
                      }`}
                    >
                      REC/PAUSE
                    </button>
                    <button
                      type="button"
                      onClick={onRecord}
                      className={`flex-1 py-1 text-[7.5px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                        transport.state === 'RECORD'
                          ? 'bg-[#dc2626] text-white border-[#fca5a5] shadow-[0_0_6px_rgba(220,38,38,0.75)]'
                          : 'bg-[#441e22] hover:bg-[#59242a] text-[#fecaca] border-[#7f1d1d]'
                      }`}
                    >
                      ● REC
                    </button>
                    <button
                      type="button"
                      data-testid="mt44-rec-mute-btn"
                      onClick={() => {
                        if (transport.state !== 'RECORD') {
                          onRecordReady();
                        }
                        patchMt44((prev) => ({ ...prev, recMuteActive: !prev.recMuteActive }));
                      }}
                      className={`flex-1 py-1 text-[7.5px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                        mt44.recMuteActive
                          ? 'bg-[#b91c1c] text-white border-[#fca5a5]'
                          : 'yamaha-tactile-key text-[#cbd5e1]'
                      }`}
                      title="REC MUTE físico: borra y graba silencio magnético con ruido CrO2/bias sin ceros digitales"
                    >
                      {mt44.recMuteActive ? 'MUTE: ON' : 'REC MUTE'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* ─── LÍNEA VISUAL DE TRANSPORTE, PISTAS Y AJUSTES DE LOOP (MT44) ─── */}
            <div className="px-1 pb-1">
              <TapeTimelinePanel
                cassette={primaryCassette}
                transport={transport}
                subscribeLiveTelemetry={subscribeLiveTelemetry}
                tracks={tracks}
                signalActivity={signalActivity}
                loop={loop}
                loopError={loopError}
                nominalSpeedMetersPerSec={YAMAHA_MT44_CONFIG.tapeSpeed.nominalSpeedMetersPerSec}
                counterDigits={3}
                counterTextOverride={counterDigits}
                onSeekMeters={onSeekMeters}
                onSetLoopIn={onSetLoopIn}
                onSetLoopOut={onSetLoopOut}
                onClearLoop={onClearLoop}
                onToggleLoop={onToggleLoop}
                variant="yamaha"
              />
            </div>
          </section>

          {/* 3. MAHAYA PB44 PASSIVE PATCHBAY */}
          <section
            aria-label="MAHAYA PB44 Passive Patchbay"
            data-testid="yamaha-pb44-module"
            className="yamaha-metal-plate rounded-[3px] flex flex-col overflow-hidden"
          >
            <div className="px-2 py-[2px] bg-[#44484e] border-b border-[#2a2e35] flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span className="font-display font-bold text-[10px] tracking-[0.16em] text-[#f4f7fb] leading-none">
                  PB44
                </span>
                <span className="text-[7px] font-mono text-[#d5dbe4] uppercase truncate leading-none">
                  Passive Patchbay · Unity 0 dB · AUX IN / LINE OUT / STEREO OUT / PHONES
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[7.5px] font-mono tabular-nums text-[#e2e8f0] leading-none">
                  {pb44.patchCords.length} cable{pb44.patchCords.length === 1 ? '' : 's'}
                </span>
                {pb44.patchCords.length > 0 && (
                  <button
                    type="button"
                    onClick={() => patchPb44((prev) => ({ ...prev, patchCords: [] }))}
                    className="yamaha-tactile-key px-1.5 py-0 text-[7px] font-mono font-bold cursor-pointer"
                  >
                    LIMPIAR
                  </button>
                )}
              </div>
            </div>

            <div className="p-1 grid grid-cols-1 md:grid-cols-[236px_1fr] gap-1 items-stretch">
              {/* LEFT: 4 Per-Track MIXER OUT Slide Switches + Accessory Terminals */}
              <div className="grid grid-cols-4 gap-1 bg-black/15 border border-black/30 rounded-[2px] p-1">
                {([0, 1, 2, 3] as const).map((idx) => {
                  const trackNum = idx + 1;
                  const sel = pb44.mixerOutSelectors[idx];
                  const recAcc = pb44.recAccessoryPatched[idx];
                  const repAcc = pb44.replayAccessoryPatched[idx];
                  return (
                    <div key={trackNum} className="flex flex-col justify-between gap-1">
                      <span className="text-[7.5px] font-mono font-bold text-[#f2f5f9] text-center leading-none">
                        OUT {trackNum}
                      </span>
                      <div className="yamaha-slide-switch grid grid-cols-3 gap-[1px] p-[1px] rounded-[2px]">
                        {(['tape-out', 'bus-l', 'bus-r'] as const).map((opt) => {
                          const lbl = opt === 'tape-out' ? 'T' : opt === 'bus-l' ? 'L' : 'R';
                          const active = sel === opt;
                          return (
                            <button
                              key={opt}
                              type="button"
                              data-testid={`pb44-track-${trackNum}-select-${opt}`}
                              onClick={() =>
                                patchPb44((prev) => {
                                  const next = [...prev.mixerOutSelectors] as [
                                    Pb44MixerOutSelect,
                                    Pb44MixerOutSelect,
                                    Pb44MixerOutSelect,
                                    Pb44MixerOutSelect,
                                  ];
                                  next[idx] = opt;
                                  return { ...prev, mixerOutSelectors: next };
                                })
                              }
                              className={`py-[1px] text-[7px] font-mono font-bold rounded-[1px] cursor-pointer ${
                                active
                                  ? 'bg-[#6d9ac8] text-[#08121e]'
                                  : 'text-[#aeb7c4] hover:text-white'
                              }`}
                              title={`MIXER OUT ${trackNum}: ${
                                opt === 'tape-out' ? 'TAPE OUT' : opt === 'bus-l' ? 'BUS L' : 'BUS R'
                              }`}
                            >
                              {lbl}
                            </button>
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          patchPb44((prev) => {
                            const next = [...prev.recAccessoryPatched] as [
                              boolean,
                              boolean,
                              boolean,
                              boolean,
                            ];
                            next[idx] = !next[idx];
                            return { ...prev, recAccessoryPatched: next };
                          });
                          if (!recAcc && onOpenFxRoutingForPoint) {
                            onOpenFxRoutingForPoint(`ch-${trackNum}:pre-record-bus`);
                          }
                        }}
                        className={`py-[1px] text-[6.5px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                          recAcc
                            ? 'bg-[#9a3412] text-[#ffedd5] border-[#fb923c]'
                            : 'bg-[#252931] text-[#cbd5e1] border-[#1a1d23]'
                        }`}
                        title="PB44 Recording System Accessory Terminal (inserción de FX C.A.S.E. hacia MT44 LINE IN)"
                      >
                        REC:{recAcc ? 'FX' : 'N'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          patchPb44((prev) => {
                            const next = [...prev.replayAccessoryPatched] as [
                              boolean,
                              boolean,
                              boolean,
                              boolean,
                            ];
                            next[idx] = !next[idx];
                            return { ...prev, replayAccessoryPatched: next };
                          });
                          if (!repAcc && onOpenFxRoutingForPoint) {
                            onOpenFxRoutingForPoint(`tape-${trackNum}:tape-playback`);
                          }
                        }}
                        className={`py-[1px] text-[6.5px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                          repAcc
                            ? 'bg-[#1e3a5f] text-[#bae6fd] border-[#38bdf8]'
                            : 'bg-[#252931] text-[#cbd5e1] border-[#1a1d23]'
                        }`}
                        title="PB44 Replay System Accessory Terminal (inserción de FX C.A.S.E. desde MT44 LINE OUT)"
                      >
                        REP:{repAcc ? 'FX' : 'N'}
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* RIGHT: 1/4" Metal Hex-Nut Patch Jack Matrix */}
              <div className="bg-black/15 border border-black/30 rounded-[2px] p-1 flex flex-col justify-between gap-[2px]">
                <div className="flex items-center justify-between text-[6.5px] font-mono text-[#e2e8f0] leading-none">
                  <span>ORIGEN (JACKS 1/4&quot;) → CLIC EN DESTINO</span>
                  {pendingSourceJack && (
                    <span className="text-[#fde68a] font-bold">
                      CABLE: {pendingSourceJack}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-5 gap-[3px]">
                  {PB44_SOURCES.map((src) => {
                    const isSelected = pendingSourceJack === src.id;
                    const isUsed = pb44.patchCords.some((c) => c.from === src.id);
                    return (
                      <button
                        key={src.id}
                        type="button"
                        onClick={() =>
                          setPendingSourceJack((cur) => (cur === src.id ? null : src.id))
                        }
                        className={`px-1 py-[1px] text-[6.5px] font-mono font-bold border rounded-[2px] cursor-pointer flex items-center gap-1 min-w-0 leading-tight ${
                          isSelected
                            ? 'bg-[#f59e0b] text-[#140a03] border-[#fde68a]'
                            : isUsed
                            ? 'bg-[#163826] text-[#bbf7d0] border-[#22c55e]'
                            : 'bg-[#2a2e36] hover:bg-[#363c46] text-[#e2e8f0] border-[#1c2026]'
                        }`}
                        title={`Origen PB44: ${src.label}`}
                      >
                        <YamahaQuarterInchJack
                          state={isSelected ? 'selected' : isUsed ? 'used' : 'idle'}
                        />
                        <span className="truncate">{src.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-4 gap-[3px]">
                  {PB44_DESTS.map((dst) => {
                    const cord = pb44.patchCords.find((c) => c.to === dst.id);
                    return (
                      <button
                        key={dst.id}
                        type="button"
                        onClick={() => handleDestJackClick(dst.id)}
                        className={`px-1 py-[1px] text-[6.5px] font-mono font-bold border rounded-[2px] cursor-pointer flex items-center gap-1 min-w-0 leading-tight ${
                          cord
                            ? 'bg-[#7c2d12] text-[#ffedd5] border-[#fb923c]'
                            : pendingSourceJack
                            ? 'bg-[#1e293b] hover:bg-[#334155] text-[#f8fafc] border-[#f59e0b]'
                            : 'bg-[#23272e] hover:bg-[#2f3540] text-[#cbd5e1] border-[#181b21]'
                        }`}
                        title={
                          cord
                            ? `Conectado: ${cord.from} → ${cord.to} (clic para desconectar)`
                            : `Destino PB44: ${dst.label}`
                        }
                      >
                        <YamahaQuarterInchJack state={cord ? 'connected' : 'idle'} />
                        <span className="truncate">
                          {dst.label}
                          {cord ? ' ●' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {pb44.patchCords.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5 border-t border-black/30">
                    {pb44.patchCords.map((cord) => (
                      <button
                        key={`${cord.from}->${cord.to}`}
                        type="button"
                        onClick={() =>
                          patchPb44((prev) => ({
                            ...prev,
                            patchCords: prev.patchCords.filter(
                              (c) => !(c.from === cord.from && c.to === cord.to)
                            ),
                          }))
                        }
                        className="px-1.5 py-0 text-[7px] font-mono bg-[#2a1d15] text-[#fdba74] border border-[#c2410c] rounded-[2px] cursor-pointer"
                        title="Clic para retirar cable"
                      >
                        {cord.from} → {cord.to} ×
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* ═══ EXTENSIONES CREATIVAS C.A.S.E.: MASTER FX A/B ESTÉREO + INSERT MASTER L/R (M1–M3) ═══ */}
      <div
        data-testid="yamaha-creative-master-fx-strip"
        className="yamaha-metal-plate-dark rounded-[3px] p-1 grid grid-cols-1 lg:grid-cols-[1fr_1fr_1.55fr] gap-1"
      >
        {(
          [
            {
              busId: 'fx-bus-1' as const,
              retId: 'return-1' as const,
              title: 'FX A (ESTÉREO)',
              testKey: 'fxa',
              slots: masterFxASlots ?? [],
              chainBypassed: masterFxABusChainBypassed,
              ret: masterFxAReturn,
            },
            {
              busId: 'fx-bus-2' as const,
              retId: 'return-2' as const,
              title: 'FX B (ESTÉREO)',
              testKey: 'fxb',
              slots: masterFxBSlots ?? [],
              chainBypassed: masterFxBBusChainBypassed,
              ret: masterFxBReturn,
            },
          ] as const
        ).map(({ busId, retId, title, testKey, slots, chainBypassed, ret }) => {
          const nonBypassSlots = slots.filter((s) => s.processorType !== 'bypass');
          const activeSlots = chainBypassed ? [] : nonBypassSlots.filter((s) => !s.bypassed);
          const primarySlot = activeSlots[0] ?? nonBypassSlots[0] ?? slots[0] ?? null;
          const isBypassed = activeSlots.length === 0;
          const selectedType = primarySlot?.processorType ?? 'bypass';
          const desc = getProcessorDescriptor(selectedType);
          return (
            <div
              key={busId}
              className={`yamaha-dark-bay rounded-[2px] px-1.5 py-[2px] flex flex-col justify-between gap-[2px] ${
                isBypassed ? 'opacity-85' : ''
              }`}
            >
              <div className="flex items-center gap-1">
                <span className="text-[7.5px] font-display font-bold text-[#f1f5f9] tracking-wider shrink-0">
                  {title}
                </span>
                <select
                  aria-label={`Efecto estéreo Master ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                  data-testid={`master-${testKey}-select`}
                  data-bypass={isBypassed ? 'true' : 'false'}
                  value={selectedType}
                  disabled={!onChangeMasterFxProcessor}
                  onChange={(e) =>
                    onChangeMasterFxProcessor?.(busId, e.target.value as UniversalProcessorType)
                  }
                  className="case-select flex-1 min-w-0 px-1 py-0 text-[7px] font-mono cursor-pointer leading-tight"
                >
                  <option value="bypass">Sin efecto (Bypass)</option>
                  {stereoSendGroups.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.items.map((item) => (
                        <option key={item.type} value={item.type}>
                          {item.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {onEditMasterFx && primarySlot && primarySlot.processorType !== 'bypass' && (
                  <button
                    type="button"
                    data-testid={`master-${testKey}-edit-btn`}
                    onClick={() => onEditMasterFx(busId)}
                    title={`Editar ${desc.name} (${title})`}
                    className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0"
                  >
                    Editar
                  </button>
                )}
                {onToggleMasterFxBypass &&
                  primarySlot &&
                  primarySlot.processorType !== 'bypass' && (
                    <button
                      type="button"
                      data-testid={`master-${testKey}-bypass-btn`}
                      aria-pressed={!isBypassed}
                      onClick={() => onToggleMasterFxBypass(busId)}
                      className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[2px] cursor-pointer shrink-0 ${
                        isBypassed
                          ? 'bg-[#2c3037] text-[#9aa3b2] border-[#1c2026]'
                          : 'bg-[#26a65b] text-white border-[#4ade80]'
                      }`}
                    >
                      {isBypassed ? 'BYP' : 'ON'}
                    </button>
                  )}
              </div>

              {ret && onUpdateMasterFxReturn && (
                <div className="flex items-center gap-1 text-[7px] font-mono leading-none">
                  <span className="text-[#9aa3b2] shrink-0">RTN</span>
                  <input
                    type="range"
                    aria-label={`Retorno estéreo Master ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                    data-testid={`master-${testKey}-return-slider`}
                    min={0}
                    max={1.4}
                    step={0.02}
                    value={ret.volume}
                    onPointerDown={() => beginTouch(`return:${retId}:volume`)}
                    onPointerUp={endTouch}
                    onPointerCancel={endTouch}
                    onChange={(e) =>
                      onUpdateMasterFxReturn(retId, { volume: Number(e.target.value) })
                    }
                    className="flex-1 min-w-0 accent-[#6d9ac8] cursor-pointer h-3"
                  />
                  <span className="text-[#9ec5eb] font-bold tabular-nums w-7 text-right shrink-0">
                    {Math.round(ret.volume * 100)}%
                  </span>
                  <button
                    type="button"
                    data-testid={`master-${testKey}-return-mute`}
                    aria-pressed={ret.mute}
                    onClick={() => onUpdateMasterFxReturn(retId, { mute: !ret.mute })}
                    className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[2px] cursor-pointer shrink-0 ${
                      ret.mute
                        ? 'bg-[#dc2626] text-white border-[#f87171]'
                        : 'bg-[#2c3037] text-[#cbd5e1] border-[#3d4452]'
                    }`}
                  >
                    M
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {/* INSERT MASTER L/R (3 SLOTS ESTÉREO / MASTERING) */}
        <div className="yamaha-dark-bay rounded-[2px] px-1.5 py-[2px] flex flex-col gap-[2px]">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[7.5px] font-display font-bold text-[#f1f5f9] tracking-wider leading-none">
              INSERT MASTER L/R (ESTÉREO / MASTERING)
            </span>
            {onToggleMasterChainBypass && (
              <button
                type="button"
                data-testid="master-chain-bypass-btn"
                aria-pressed={!masterInsertChainBypassed}
                onClick={onToggleMasterChainBypass}
                className={`px-1.5 py-0 text-[6px] font-mono font-bold border rounded-[2px] cursor-pointer leading-tight ${
                  masterInsertChainBypassed
                    ? 'bg-[#2c3037] text-[#9aa3b2] border-[#1c2026]'
                    : 'bg-[#26a65b] text-white border-[#4ade80]'
                }`}
              >
                {masterInsertChainBypassed ? 'CADENA BYP' : 'CADENA ON'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1">
            {(
              masterInsertSlots && masterInsertSlots.length > 0
                ? masterInsertSlots.slice(0, 3)
                : ([0, 1, 2] as const).map((i) => ({
                    id: `slot-master-insert-${i + 1}`,
                    label: `Master Slot ${i + 1}`,
                    processorType: 'bypass' as UniversalProcessorType,
                    bypassed: false,
                    params: {},
                  }))
            ).map((slot, idx) => {
              const hasProc = slot.processorType !== 'bypass';
              const isBypassed = !hasProc || slot.bypassed || masterInsertChainBypassed;
              const desc = getProcessorDescriptor(slot.processorType);
              return (
                <div
                  key={slot.id}
                  data-testid={`master-slot-${idx}`}
                  className={`bg-[#090b0f] border border-[#232936] rounded-[2px] px-1 py-[1px] flex items-center gap-1 ${
                    isBypassed ? 'opacity-80' : ''
                  }`}
                >
                  <span className="text-[6.5px] font-mono font-bold text-[#9aa3b2] shrink-0">
                    M{idx + 1}
                  </span>
                  <select
                    aria-label={`Slot Master ${idx + 1} Estéreo y Mastering`}
                    data-testid={`master-slot-${idx}-select`}
                    data-bypass={isBypassed ? 'true' : 'false'}
                    value={slot.processorType}
                    disabled={!onSelectMasterInsertProcessor}
                    onChange={(e) =>
                      onSelectMasterInsertProcessor?.(
                        slot.id,
                        e.target.value as UniversalProcessorType
                      )
                    }
                    className="case-select flex-1 min-w-0 px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight"
                  >
                    <option value="bypass">Sin efecto (Bypass)</option>
                    {masteringGroups.map((group) => (
                      <optgroup key={group.key} label={group.label}>
                        {group.items.map((item) => (
                          <option key={item.type} value={item.type}>
                            {item.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {hasProc && onEditMasterInsertSlot && (
                    <button
                      type="button"
                      data-testid={`master-slot-${idx}-edit-btn`}
                      onClick={() => onEditMasterInsertSlot(slot.id, idx)}
                      title={`Editar ${desc.name} (Master Slot ${idx + 1})`}
                      className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0"
                    >
                      Ed.
                    </button>
                  )}
                  {hasProc && onToggleMasterInsertBypass && (
                    <button
                      type="button"
                      data-testid={`master-slot-${idx}-bypass-btn`}
                      aria-pressed={!isBypassed}
                      onClick={() => onToggleMasterInsertBypass(slot.id)}
                      className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[2px] cursor-pointer shrink-0 ${
                        isBypassed
                          ? 'bg-[#2c3037] text-[#9aa3b2] border-[#1c2026]'
                          : 'bg-[#26a65b] text-white border-[#4ade80]'
                      }`}
                    >
                      {isBypassed ? 'BYP' : 'ON'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});
