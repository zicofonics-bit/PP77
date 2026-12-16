import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import type { CassetteLengthCode } from '../../cassette/CassetteFormat';
import {
  parsePortableCassettePackage,
  type StoredCassetteBundle,
} from '../../cassette/CassetteLibrary';
import type { TrackSignalActivityTuple } from '../../cassette/TapeActivity';
import {
  getMonoInsertCatalog,
  getProcessorDescriptor,
  getStereoMasterCatalog,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { CLARION_5500_EQUALIZER_HARDWARE_CONFIG } from '../../dsp/equalizers/EqClarion5500';
import { CLARION_5500_PREAMP_HARDWARE_CONFIG } from '../../dsp/preamps/PreampClarion5500';
import type { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import { TAPE_PROFILES, type TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import {
  buildChannelInputSelectorModel,
  parseChannelInputSelectorValue,
} from '../../audio/AudioInputCatalog';
import {
  type AudioInputDeviceInfo,
  type EngineLiveTelemetry,
} from '../../engine/AudioEngine';
import { CLARION_5500_CONFIG } from '../../machines/clarion5500/Clarion5500Config';
import type { ClarionStereoDeckCommand } from '../../machines/clarion5500/Clarion5500System';
import type {
  Clarion5500SystemSessionExtension,
  Xa5500ChannelInputSource,
  Xa5500EchoMode,
  Xa5500RhythmPreset,
  Xa5500StereoDeckRecordSource,
  Xa5500TapeSelector,
  Xd5500ChannelMode,
  Xd5500MonitorSelect,
} from '../../machines/clarion5500/Clarion5500Types';
import { XA5500_RHYTHM_PRESET_LABELS } from '../../machines/clarion5500/ClarionXa5500RhythmUnit';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../../machines/HardwareModuleCatalog';
import type { MachineId } from '../../machines/Machine';
import type {
  ProcessorRackSlotConfig,
  SendInsertTap,
  UniversalReturnChannelConfig,
} from '../../routing/UniversalRoutingTypes';
import type {
  ChannelMixerState,
  LoopRangeState,
  TransportSnapshot,
} from '../../session/Session';
import type { TrackState } from '../../session/Track';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { MasterOutputLedMeter } from '../meters/MasterOutputLedMeter';
import { TapeTimelinePanel } from '../transport/TapeTimelinePanel';
import {
  ClarionCassetteWindow,
  ClarionDinJack,
  ClarionLedBarKey,
  ClarionPanSlider,
  ClarionQuarterInchJack,
  ClarionRackHandleSide,
  ClarionVerticalBankFader,
} from './ClarionHardwareParts';

export interface ClarionChannelFxSendInfo {
  gain: number;
  insertTap: SendInsertTap;
}

export interface ClarionRackViewProps {
  extension: Clarion5500SystemSessionExtension;
  primaryCassette: CassetteState;
  secondaryCassette: CassetteState | null;
  transport: TransportSnapshot;
  telemetry: KernelTelemetrySnapshot;
  channels: readonly ChannelMixerState[];
  audioInputDevices: readonly AudioInputDeviceInfo[];
  availablePhysicalInputs: number;
  hasTestSynthChannel: boolean;
  micConnected: boolean;
  connectedDeviceSummary: string | null;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onUpdateExtension: (
    updater: (prev: Clarion5500SystemSessionExtension) => Clarion5500SystemSessionExtension
  ) => void;
  onDispatchStereoDeckCommand: (command: ClarionStereoDeckCommand, value?: number) => void;
  onInsertNewBlankSecondaryCassette: (params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }) => void;
  onExportSecondaryCassetteJson: () => string | null;
  onImportSecondaryCassetteBundle: (bundle: StoredCassetteBundle) => { ok: boolean; error?: string };
  onChannelAudioInputChange: (
    channelIndex: number,
    deviceId: string,
    inputChannel: number
  ) => void;
  onDetectAudioDevices: () => void;
  onEnsureAudioDevices?: () => void;
  onTriggerSynthNote: (freq: number) => void;
  onImportAudioFile: (channelIndex: number, file: File) => void;

  // XD-5500 transport & cassette
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRecord: () => void;
  onRecordReady: () => void;
  onPunchInOut?: () => void;
  recordingError?: string | null;
  onRewind: () => void;
  onFastForward: () => void;
  onZeroReturn: () => void;
  onResetCounter: () => void;
  onSetMemory: () => void;
  onClearMemory: () => void;
  onSearchMemory: () => void;
  onSeekMeters: (meters: number) => void;
  onSetPhonesLevel: (level: number) => void;
  onOpenCassetteDialog: () => void;
  onOpenFxRoutingForPoint?: (pointId: string) => void;

  // Línea de tiempo, actividad de pistas y ajustes de Loop
  tracks?: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
  onToggleLoop?: () => void;

  // Extensiones creativas universales C.A.S.E.
  channelInputInsertSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  channelPostEqSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  channelFxSends?: readonly { fxA: ClarionChannelFxSendInfo; fxB: ClarionChannelFxSendInfo }[];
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

const XD_LED_THRESHOLDS = CLARION_5500_CONFIG.xd5500.ledSegmentThresholdsDb.value;
const GRAPHIC_EQ_FREQS = CLARION_5500_CONFIG.xa5500.graphicEqCenterFreqsHz.value;
const GRAPHIC_EQ_LABELS = ['63', '160', '400', '1k', '2.5k', '6.3k', '16k'] as const;

const RHYTHM_PRESET_ORDER: readonly Xa5500RhythmPreset[] = [
  'beguine',
  'bossa-nova',
  'bossa-rock',
  'rock',
  'swing',
  'march',
  'waltz-rock',
  'waltz',
];

const TAPE_SELECTOR_OPTIONS: ReadonlyArray<{
  id: Xa5500TapeSelector;
  label: string;
  eqLabel: string;
  formulationId: TapeFormulationId;
}> = [
  { id: 'normal', label: 'NORMAL', eqLabel: '120µs', formulationId: 'tdk-d' },
  { id: 'fecr', label: 'FeCr', eqLabel: '70µs', formulationId: 'sony-fecr' },
  { id: 'cro2', label: 'CrO₂', eqLabel: '70µs', formulationId: 'tdk-sa' },
  { id: 'metal', label: 'METAL', eqLabel: '70µs', formulationId: 'tdk-ma' },
];

const STEREO_DECK_LED_THRESHOLDS = [-20, -14, -10, -6, -3, 0, 3, 6] as const;

function computeCounter3Digits(posMeters: number, zeroRefMeters: number): string {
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

function linearLevelToDb(val: number): number {
  if (!Number.isFinite(val) || val <= 1e-4) return -60;
  return Math.max(-60, Math.min(12, 20 * Math.log10(val)));
}

interface ClarionDiscreteFlags {
  xdRecordWaitingFlash: boolean;
  xaApcActive: boolean;
  xaApcDetectedGaps: number;
  xaStereoDeckState: TransportSnapshot['state'];
}

function createInitialClarionFlags(
  extension: Clarion5500SystemSessionExtension,
  fromTelemetry?: KernelTelemetrySnapshot
): ClarionDiscreteFlags {
  const src = fromTelemetry?.clarionTelemetry;
  return {
    xdRecordWaitingFlash: Boolean(src?.xdRecordWaitingFlash),
    xaApcActive: Boolean(src?.xaApcActive),
    xaApcDetectedGaps: src?.xaApcDetectedGaps ?? 0,
    xaStereoDeckState:
      src?.xaStereoDeckTransport?.state ?? extension.xa5500.stereoDeck.transportSnapshot.state,
  };
}

const XD_LED_THRESHOLDS_DESC: readonly number[] = [...XD_LED_THRESHOLDS].reverse();

function computeXd12SegVisualSignature(level: number, peak: number): string {
  const levelDb = linearLevelToDb(level);
  const peakDb = linearLevelToDb(peak);
  let litMask = 0;
  let peakMask = 0;
  for (let i = 0; i < XD_LED_THRESHOLDS_DESC.length; i++) {
    const thresh = XD_LED_THRESHOLDS_DESC[i];
    const lit = levelDb >= thresh;
    if (lit) {
      litMask |= 1 << i;
    } else if (peakDb >= thresh && peakDb < thresh + 4) {
      peakMask |= 1 << i;
    }
  }
  const lvlText = levelDb > -55 ? levelDb.toFixed(1) : '-inf';
  const pkText = peakDb > -55 ? peakDb.toFixed(1) : '-inf';
  return `${litMask}|${peakMask}|${lvlText}|${pkText}`;
}

function computeStereoDeckLedMask(level: number): number {
  const db = linearLevelToDb(level);
  let mask = 0;
  for (let i = 0; i < STEREO_DECK_LED_THRESHOLDS.length; i++) {
    if (db >= STEREO_DECK_LED_THRESHOLDS[i]) {
      mask |= 1 << i;
    }
  }
  return mask;
}

const Xd12SegmentScaleLabels = React.memo(() => (
  <div className="flex flex-col justify-between text-[5.5px] font-mono text-[#a3acb9] leading-none py-[1px] text-right w-4">
    {XD_LED_THRESHOLDS_DESC.map((th, i) => (
      <span key={th} className={th >= 0 ? 'text-[#f87171] font-bold' : ''}>
        {i === 0 || th === 0 || th === -6 || th === -20 ? `${th >= 0 ? `+${th}` : th}` : '·'}
      </span>
    ))}
  </div>
));

/**
 * Tall recessed vertical 12-segment LED bar meter matching the Clarion XD-5500 top channel meters.
 */
const Xd12SegmentMeter: React.FC<{
  channelNumber: number;
  level: number;
  peak: number;
}> = React.memo(({ channelNumber, level, peak }) => {
  const levelDb = linearLevelToDb(level);
  const peakDb = linearLevelToDb(peak);

  return (
    <div
      data-testid={`xd5500-ch-${channelNumber}-12seg-meter`}
      className="w-full flex items-center justify-center gap-1 select-none"
      title={`XD-5500 CH ${channelNumber}: ${levelDb > -55 ? `${levelDb.toFixed(1)} dB` : '-∞ dB'} (Pico ${peakDb > -55 ? `${peakDb.toFixed(1)} dB` : '-∞'})`}
    >
      <div
        style={{ contain: 'layout style paint' }}
        className="clarion-dark-bay rounded-[2px] px-1.5 py-1 flex items-stretch gap-1.5 w-[56px]"
      >
        <Xd12SegmentScaleLabels />
        <div className="flex-1 flex flex-col gap-[2px]">
          {XD_LED_THRESHOLDS_DESC.map((thresh) => {
            const isRed = thresh >= 0;
            const isAmber = thresh >= -6 && thresh < 0;
            const lit = levelDb >= thresh;
            const peakHold = !lit && peakDb >= thresh && peakDb < thresh + 4;
            const active = lit || peakHold;
            const color = isRed
              ? active
                ? 'bg-[#ef4444] shadow-[0_0_5px_rgba(239,68,68,0.85)]'
                : 'bg-[#2c1214]'
              : isAmber
              ? active
                ? 'bg-[#f59e0b] shadow-[0_0_4px_rgba(245,158,11,0.75)]'
                : 'bg-[#2a1f0b]'
              : active
              ? 'bg-[#84cc16] shadow-[0_0_4px_rgba(132,204,22,0.75)]'
              : 'bg-[#172812]';
            return (
              <div
                key={thresh}
                data-threshold-db={thresh}
                data-lit={lit ? 'true' : 'false'}
                className={`h-[4px] w-full rounded-[1px] ${color}`}
                style={{ opacity: peakHold ? 0.85 : 1 }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
});

const ClarionLiveXd12SegMeter: React.FC<{
  channelNumber: number;
  channelIdx: number;
  initialLevel: number;
  initialPeak: number;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ channelNumber, channelIdx, initialLevel, initialPeak, subscribeLiveTelemetry }) => {
  const [readings, setReadings] = useState(() => ({
    level: initialLevel,
    peak: initialPeak,
  }));
  const readingsRef = useRef(readings);
  readingsRef.current = readings;

  useEffect(() => {
    const prev = readingsRef.current;
    if (prev.level === initialLevel && prev.peak === initialPeak) return;
    const next = { level: initialLevel, peak: initialPeak };
    readingsRef.current = next;
    setReadings(next);
  }, [initialLevel, initialPeak]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const cTel = live.telemetry.clarionTelemetry;
      if (!cTel) return;
      const nextLevel = cTel.xd12SegLevels[channelIdx] ?? 0;
      const nextPeak = cTel.xd12SegPeaks[channelIdx] ?? 0;
      const prev = readingsRef.current;
      if (prev.level === nextLevel && prev.peak === nextPeak) return;
      if (
        computeXd12SegVisualSignature(prev.level, prev.peak) ===
        computeXd12SegVisualSignature(nextLevel, nextPeak)
      ) {
        return;
      }
      const next = { level: nextLevel, peak: nextPeak };
      readingsRef.current = next;
      setReadings(next);
    });
  }, [subscribeLiveTelemetry, channelIdx]);

  return (
    <Xd12SegmentMeter
      channelNumber={channelNumber}
      level={readings.level}
      peak={readings.peak}
    />
  );
});

const ClarionLiveXdCassetteWindow: React.FC<{
  cassette: CassetteState;
  initialPositionMeters: number;
  initialTransportState: TransportSnapshot['state'];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onDoorClick: () => void;
  title: string;
}> = React.memo(({
  cassette,
  initialPositionMeters,
  initialTransportState,
  subscribeLiveTelemetry,
  onDoorClick,
  title,
}) => {
  const [windowState, setWindowState] = useState(() => ({
    positionMeters: initialPositionMeters,
    state: initialTransportState,
  }));
  const windowStateRef = useRef(windowState);
  windowStateRef.current = windowState;

  useEffect(() => {
    if (windowStateRef.current.positionMeters === initialPositionMeters) return;
    const next = { ...windowStateRef.current, positionMeters: initialPositionMeters };
    windowStateRef.current = next;
    setWindowState(next);
  }, [initialPositionMeters]);

  useEffect(() => {
    if (windowStateRef.current.state === initialTransportState) return;
    const next = { ...windowStateRef.current, state: initialTransportState };
    windowStateRef.current = next;
    setWindowState(next);
  }, [initialTransportState]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const prev = windowStateRef.current;
      if (
        prev.state === live.transport.state &&
        Math.abs(prev.positionMeters - live.transport.positionMeters) < 0.1
      ) {
        return;
      }
      const next = { positionMeters: live.transport.positionMeters, state: live.transport.state };
      windowStateRef.current = next;
      setWindowState(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <ClarionCassetteWindow
      cassette={cassette}
      positionMeters={windowState.positionMeters}
      transportState={windowState.state}
      variant="xd"
      legend="XD-5500 · 3¾ ips · 2-HEAD"
      onDoorClick={onDoorClick}
      title={title}
    />
  );
});

const ClarionLiveXdCounter: React.FC<{
  initialPositionMeters: number;
  initialZeroReferenceMeters: number;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialPositionMeters, initialZeroReferenceMeters, subscribeLiveTelemetry }) => {
  const [digits, setDigits] = useState(() =>
    computeCounter3Digits(initialPositionMeters, initialZeroReferenceMeters)
  );
  const digitsRef = useRef(digits);
  digitsRef.current = digits;

  useEffect(() => {
    const next = computeCounter3Digits(initialPositionMeters, initialZeroReferenceMeters);
    if (digitsRef.current === next) return;
    digitsRef.current = next;
    setDigits(next);
  }, [initialPositionMeters, initialZeroReferenceMeters]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = computeCounter3Digits(
        live.transport.positionMeters,
        live.transport.zeroReferenceMeters
      );
      if (digitsRef.current === next) return;
      digitsRef.current = next;
      setDigits(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <div
      data-testid="xd5500-counter"
      className="text-[11px] font-mono font-bold tracking-[0.14em] text-[#f3efe3] tabular-nums leading-none bg-[#050608] px-1 py-[1px] rounded-[1px] border border-[#23262e]"
    >
      {digits}
    </div>
  );
});

const ClarionLiveXaCounter: React.FC<{
  initialPositionMeters: number;
  initialZeroReferenceMeters: number;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialPositionMeters, initialZeroReferenceMeters, subscribeLiveTelemetry }) => {
  const [digits, setDigits] = useState(() =>
    computeCounter3Digits(initialPositionMeters, initialZeroReferenceMeters)
  );
  const digitsRef = useRef(digits);
  digitsRef.current = digits;

  useEffect(() => {
    const next = computeCounter3Digits(initialPositionMeters, initialZeroReferenceMeters);
    if (digitsRef.current === next) return;
    digitsRef.current = next;
    setDigits(next);
  }, [initialPositionMeters, initialZeroReferenceMeters]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const xt = live.telemetry.clarionTelemetry?.xaStereoDeckTransport;
      if (!xt) return;
      const next = computeCounter3Digits(xt.positionMeters, xt.zeroReferenceMeters);
      if (digitsRef.current === next) return;
      digitsRef.current = next;
      setDigits(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <span
      data-testid="xa5500-deck-counter"
      className="text-[10px] font-mono font-bold tracking-[0.12em] text-[#f3efe3] tabular-nums bg-[#07080a] px-1 py-[1px] rounded-[1px] border border-[#272a33] leading-none"
    >
      {digits}
    </span>
  );
});

const IDLE_STEREO_DECK_METERS: [number, number] = [0, 0];

const ClarionLiveXaStereoMeters: React.FC<{
  initialMeters: [number, number];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialMeters, subscribeLiveTelemetry }) => {
  const [meters, setMeters] = useState<[number, number]>(() => [
    initialMeters[0] ?? 0,
    initialMeters[1] ?? 0,
  ]);
  const metersRef = useRef(meters);
  metersRef.current = meters;

  const initM0 = initialMeters[0] ?? 0;
  const initM1 = initialMeters[1] ?? 0;
  useEffect(() => {
    const prev = metersRef.current;
    if (prev[0] === initM0 && prev[1] === initM1) return;
    const next: [number, number] = [initM0, initM1];
    metersRef.current = next;
    setMeters(next);
  }, [initM0, initM1]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const cTel = live.telemetry.clarionTelemetry;
      if (!cTel) return;
      const m0 = cTel.xaStereoDeckMeters[0] ?? 0;
      const m1 = cTel.xaStereoDeckMeters[1] ?? 0;
      const prev = metersRef.current;
      if (prev[0] === m0 && prev[1] === m1) return;
      if (
        computeStereoDeckLedMask(prev[0]) === computeStereoDeckLedMask(m0) &&
        computeStereoDeckLedMask(prev[1]) === computeStereoDeckLedMask(m1)
      ) {
        return;
      }
      const next: [number, number] = [m0, m1];
      metersRef.current = next;
      setMeters(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <div style={{ contain: 'layout style paint' }} className="flex flex-col gap-[2px]">
      {(['L', 'R'] as const).map((chLbl, chI) => {
        const db = linearLevelToDb(meters[chI] ?? 0);
        return (
          <div key={chLbl} className="flex items-center gap-1">
            <span className="text-[6px] font-mono font-bold text-[#a3acb9] w-2">
              {chLbl}
            </span>
            <div className="flex-1 grid grid-cols-8 gap-[2px] bg-[#090a0d] border border-[#262a33] rounded-[1px] p-[2px]">
              {STEREO_DECK_LED_THRESHOLDS.map((th) => {
                const lit = db >= th;
                const isRed = th >= 0;
                return (
                  <div
                    key={th}
                    className={`h-[4px] rounded-[1px] ${
                      lit
                        ? isRed
                          ? 'bg-[#ef4444]'
                          : 'bg-[#84cc16]'
                        : isRed
                        ? 'bg-[#2c1214]'
                        : 'bg-[#172812]'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
      <div className="flex justify-between pl-3 text-[5px] font-mono text-[#7c8594] leading-none">
        <span>-20</span>
        <span>-10</span>
        <span>-3</span>
        <span className="text-[#ef4444]">0</span>
        <span className="text-[#ef4444]">+6dB</span>
      </div>
    </div>
  );
});

const ClarionLiveXaCassetteWindow: React.FC<{
  cassette: CassetteState | null;
  initialPositionMeters: number;
  initialTransportState: TransportSnapshot['state'];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ cassette, initialPositionMeters, initialTransportState, subscribeLiveTelemetry }) => {
  const [windowState, setWindowState] = useState(() => ({
    positionMeters: initialPositionMeters,
    state: initialTransportState,
  }));
  const windowStateRef = useRef(windowState);
  windowStateRef.current = windowState;

  useEffect(() => {
    if (windowStateRef.current.positionMeters === initialPositionMeters) return;
    const next = { ...windowStateRef.current, positionMeters: initialPositionMeters };
    windowStateRef.current = next;
    setWindowState(next);
  }, [initialPositionMeters]);

  useEffect(() => {
    if (windowStateRef.current.state === initialTransportState) return;
    const next = { ...windowStateRef.current, state: initialTransportState };
    windowStateRef.current = next;
    setWindowState(next);
  }, [initialTransportState]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const xt = live.telemetry.clarionTelemetry?.xaStereoDeckTransport;
      if (!xt) return;
      const prev = windowStateRef.current;
      if (
        prev.state === xt.state &&
        Math.abs(prev.positionMeters - xt.positionMeters) < 0.1
      ) {
        return;
      }
      const next = { positionMeters: xt.positionMeters, state: xt.state };
      windowStateRef.current = next;
      setWindowState(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <ClarionCassetteWindow
      cassette={cassette}
      positionMeters={windowState.positionMeters}
      transportState={windowState.state}
      variant="xa"
      legend="STEREO MASTER DECK"
    />
  );
});

const ClarionLiveRhythmDownbeatLed: React.FC<{
  running: boolean;
  initialLit: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ running, initialLit, subscribeLiveTelemetry }) => {
  const [lit, setLit] = useState(initialLit);
  const litRef = useRef(lit);
  litRef.current = lit;

  useEffect(() => {
    if (litRef.current === initialLit) return;
    litRef.current = initialLit;
    setLit(initialLit);
  }, [initialLit]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextLit = Boolean(live.telemetry.clarionTelemetry?.rhythmDownbeatBarLed);
      if (litRef.current === nextLit) return;
      litRef.current = nextLit;
      setLit(nextLit);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <span
      data-testid="xa5500-rhythm-downbeat-led"
      aria-label="Indicador primer tiempo de compás"
      className={`w-2 h-2 rounded-full border ${
        lit && running
          ? 'bg-[#ef4444] border-[#fca5a5] shadow-[0_0_6px_rgba(239,68,68,0.9)]'
          : 'bg-[#2a1416] border-[#452124]'
      }`}
    />
  );
});

export const ClarionRackView: React.FC<ClarionRackViewProps> = React.memo(({
  extension,
  primaryCassette,
  secondaryCassette,
  transport,
  telemetry,
  channels,
  audioInputDevices,
  availablePhysicalInputs,
  hasTestSynthChannel,
  micConnected,
  connectedDeviceSummary,
  subscribeLiveTelemetry,
  onUpdateExtension,
  onDispatchStereoDeckCommand,
  onInsertNewBlankSecondaryCassette,
  onExportSecondaryCassetteJson,
  onImportSecondaryCassetteBundle,
  onChannelAudioInputChange,
  onDetectAudioDevices,
  onEnsureAudioDevices,
  onTriggerSynthNote,
  onImportAudioFile,
  onPlay,
  onStop,
  onPause,
  onRecord,
  onRecordReady,
  onPunchInOut,
  recordingError,
  onRewind,
  onFastForward,
  onZeroReturn,
  onResetCounter,
  onSetMemory,
  onClearMemory,
  onSearchMemory,
  onSeekMeters,
  onSetPhonesLevel,
  onOpenCassetteDialog,
  onOpenFxRoutingForPoint,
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
  const [liveClarionFlags, setLiveClarionFlags] = useState<ClarionDiscreteFlags>(() =>
    createInitialClarionFlags(extension, telemetry)
  );
  const [liveTransportMeta, setLiveTransportMeta] = useState<{
    state: TransportSnapshot['state'];
    hasMemory: boolean;
  }>(() => ({
    state: transport.state,
    hasMemory: transport.memoryMeters !== null,
  }));
  const liveTransportMetaRef = useRef(liveTransportMeta);
  liveTransportMetaRef.current = liveTransportMeta;
  const liveClarionFlagsRef = useRef(liveClarionFlags);
  liveClarionFlagsRef.current = liveClarionFlags;

  const [deckNotice, setDeckNotice] = useState<string | null>(null);
  const secondaryImportRef = useRef<HTMLInputElement>(null);
  const trackImportInputRefs = useRef<Array<HTMLInputElement | null>>([null, null, null, null]);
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

  useEffect(() => {
    const nextHasMemory = transport.memoryMeters !== null;
    const prev = liveTransportMetaRef.current;
    if (prev.state === transport.state && prev.hasMemory === nextHasMemory) return;
    const next = { state: transport.state, hasMemory: nextHasMemory };
    liveTransportMetaRef.current = next;
    setLiveTransportMeta(next);
  }, [transport.state, transport.memoryMeters]);

  useEffect(() => {
    const cTel = telemetry.clarionTelemetry;
    const fallbackDeckState = extension.xa5500.stereoDeck.transportSnapshot.state;
    const prev = liveClarionFlagsRef.current;
    const nextFlash = Boolean(cTel?.xdRecordWaitingFlash);
    const nextApcActive = Boolean(cTel?.xaApcActive);
    const nextGaps = cTel?.xaApcDetectedGaps ?? 0;
    const nextDeckState = cTel?.xaStereoDeckTransport?.state ?? fallbackDeckState;
    if (
      prev.xdRecordWaitingFlash === nextFlash &&
      prev.xaApcActive === nextApcActive &&
      prev.xaApcDetectedGaps === nextGaps &&
      prev.xaStereoDeckState === nextDeckState
    ) {
      return;
    }
    const next = {
      xdRecordWaitingFlash: nextFlash,
      xaApcActive: nextApcActive,
      xaApcDetectedGaps: nextGaps,
      xaStereoDeckState: nextDeckState,
    };
    liveClarionFlagsRef.current = next;
    setLiveClarionFlags(next);
  }, [telemetry.clarionTelemetry, extension.xa5500.stereoDeck.transportSnapshot.state]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextHasMemory = live.transport.memoryMeters !== null;
      const prevMeta = liveTransportMetaRef.current;
      if (prevMeta.state !== live.transport.state || prevMeta.hasMemory !== nextHasMemory) {
        const nextMeta = { state: live.transport.state, hasMemory: nextHasMemory };
        liveTransportMetaRef.current = nextMeta;
        setLiveTransportMeta(nextMeta);
      }
      const cTel = live.telemetry.clarionTelemetry;
      if (cTel) {
        const prevFlags = liveClarionFlagsRef.current;
        const nextDeckState =
          cTel.xaStereoDeckTransport?.state ?? prevFlags.xaStereoDeckState;
        if (
          prevFlags.xdRecordWaitingFlash !== cTel.xdRecordWaitingFlash ||
          prevFlags.xaApcActive !== cTel.xaApcActive ||
          prevFlags.xaApcDetectedGaps !== cTel.xaApcDetectedGaps ||
          prevFlags.xaStereoDeckState !== nextDeckState
        ) {
          const nextFlags = {
            xdRecordWaitingFlash: cTel.xdRecordWaitingFlash,
            xaApcActive: cTel.xaApcActive,
            xaApcDetectedGaps: cTel.xaApcDetectedGaps,
            xaStereoDeckState: nextDeckState,
          };
          liveClarionFlagsRef.current = nextFlags;
          setLiveClarionFlags(nextFlags);
        }
      }
    });
  }, [subscribeLiveTelemetry]);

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

  const { xd5500, xa5500, interconnect } = extension;
  const stereoDeckTransport =
    telemetry.clarionTelemetry?.xaStereoDeckTransport ?? xa5500.stereoDeck.transportSnapshot;

  const hasCustomXaPreOrEq = xa5500.channels.some(
    (ch) =>
      (ch.preampModelId ?? 'clarion-5500') !== 'clarion-5500' ||
      (ch.eqModelId ?? 'clarion-5500') !== 'clarion-5500'
  );

  const xdIsRecordWaiting =
    liveClarionFlags.xdRecordWaitingFlash ||
    liveTransportMeta.state === 'RECORD_READY' ||
    liveTransportMeta.state === 'RECORD_PAUSE';
  const xdIsRecording = liveTransportMeta.state === 'RECORD';
  const xdIsPlaying = liveTransportMeta.state === 'PLAY';
  const xdIsPaused =
    liveTransportMeta.state === 'PAUSE' || liveTransportMeta.state === 'RECORD_PAUSE';
  const xdIsRew = liveTransportMeta.state === 'REWIND' || liveTransportMeta.state === 'ZERO_RETURN';
  const xdIsFf = liveTransportMeta.state === 'FAST_FORWARD';

  const deckState = liveClarionFlags.xaStereoDeckState;
  const deckIsRec =
    deckState === 'RECORD' || deckState === 'RECORD_PAUSE' || deckState === 'RECORD_READY';
  const deckIsPlay = deckState === 'PLAY';
  const deckIsPause = deckState === 'PAUSE' || deckState === 'RECORD_PAUSE';
  const deckIsRew = deckState === 'REWIND' || deckState === 'ZERO_RETURN';
  const deckIsFf = deckState === 'FAST_FORWARD';

  const patchXd = (
    mutator: (
      prev: Clarion5500SystemSessionExtension['xd5500']
    ) => Clarion5500SystemSessionExtension['xd5500']
  ) => {
    onUpdateExtension((prev) => ({
      ...prev,
      xd5500: mutator(prev.xd5500),
    }));
  };

  const patchXa = (
    mutator: (
      prev: Clarion5500SystemSessionExtension['xa5500']
    ) => Clarion5500SystemSessionExtension['xa5500']
  ) => {
    onUpdateExtension((prev) => ({
      ...prev,
      xa5500: mutator(prev.xa5500),
    }));
  };

  const patchInterconnect = (
    mutator: (
      prev: Clarion5500SystemSessionExtension['interconnect']
    ) => Clarion5500SystemSessionExtension['interconnect']
  ) => {
    onUpdateExtension((prev) => ({
      ...prev,
      interconnect: mutator(prev.interconnect),
    }));
  };

  const handleXdChannelUpdate = (
    idx: number,
    patch: Partial<Clarion5500SystemSessionExtension['xd5500']['channels'][number]>
  ) => {
    patchXd((prev) => {
      const next = prev.channels.map((ch, i) =>
        i === idx ? { ...ch, ...patch } : ch
      ) as Clarion5500SystemSessionExtension['xd5500']['channels'];
      return { ...prev, channels: next };
    });
  };

  const handleXaChannelUpdate = (
    idx: number,
    patch: Partial<Clarion5500SystemSessionExtension['xa5500']['channels'][number]>
  ) => {
    patchXa((prev) => {
      const next = prev.channels.map((ch, i) =>
        i === idx ? { ...ch, ...patch } : ch
      ) as Clarion5500SystemSessionExtension['xa5500']['channels'];
      return { ...prev, channels: next };
    });
  };

  const handleExportSecondaryCassette = () => {
    const json = onExportSecondaryCassetteJson();
    if (!json) {
      setDeckNotice('No hay cassette estéreo cargado en XA-5500.');
      return;
    }
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clarion-xa5500-master-${(secondaryCassette?.shellState.label ?? 'tape')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDeckNotice('Cassette estéreo de XA-5500 exportado.');
  };

  const handleImportSecondaryFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parsePortableCassettePackage(text);
      const res = onImportSecondaryCassetteBundle(parsed);
      setDeckNotice(
        res.ok
          ? `Cassette "${parsed.state.shellState.label}" cargado en el deck XA-5500.`
          : res.error ?? 'Error al cargar cassette estéreo.'
      );
    } catch {
      setDeckNotice('Archivo JSON de cassette estéreo no válido.');
    }
  };

  const xdOrderClass = interconnect.rackOrder === 'xd-top' ? 'order-1' : 'order-2';
  const xaOrderClass = interconnect.rackOrder === 'xd-top' ? 'order-2' : 'order-1';

  return (
    <div
      data-testid="clarion-5500-rack-view"
      className="flex flex-col gap-1 p-1 bg-[#141311] text-[#f0ede5] select-none w-full"
    >
      {/* ═══ BARRA COMPACTA DE PATCHING DEL RACK MODULAR (XD-5500 ↔ XA-5500) ═══ */}
      <div className="bg-[#1b1a17] border border-[#3a362f] rounded-[3px] px-2 py-[2px] flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="px-1.5 py-[1px] bg-[#a49f94] text-[#171614] font-display font-extrabold text-[9px] tracking-[0.14em] rounded-[2px] border border-[#3d3a33] whitespace-nowrap leading-none">
            CLARION
          </span>
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="font-display font-bold text-[10px] tracking-wider text-[#f0ede5] truncate">
              XD-5500 + XA-5500 · SYSTEM 1983
            </span>
            <span className="font-mono text-[7.5px] text-[#aca69a] hidden xl:inline truncate">
              Rack modular · 4 Pistas (2 cabezales, 3¾ ips) + Hybrid Multi Mixing Machine
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="clarion-rack-order-toggle"
            onClick={() =>
              patchInterconnect((prev) => ({
                ...prev,
                rackOrder: prev.rackOrder === 'xd-top' ? 'xa-top' : 'xd-top',
              }))
            }
            title="Intercambiar posición vertical de XD-5500 y XA-5500 en el rack con ruedas"
            className="px-1.5 py-[1px] text-[7.5px] font-mono font-bold bg-[#282622] hover:bg-[#35322c] text-[#f0ede5] border border-[#4a453c] rounded-[2px] whitespace-nowrap cursor-pointer"
          >
            {interconnect.rackOrder === 'xd-top'
              ? 'RACK: XD-5500 ARRIBA ⇄'
              : 'RACK: XA-5500 ARRIBA ⇄'}
          </button>

          <button
            type="button"
            data-testid="clarion-din-link-toggle"
            aria-pressed={interconnect.dinRemoteLinked}
            onClick={() =>
              patchInterconnect((prev) => ({
                ...prev,
                dinRemoteLinked: !prev.dinRemoteLinked,
              }))
            }
            title="Enlace remoto DIN 8 pines XD-5500 ↔ XA-5500"
            className={`px-1.5 py-[1px] text-[7.5px] font-mono font-bold border rounded-[2px] whitespace-nowrap cursor-pointer ${
              interconnect.dinRemoteLinked
                ? 'bg-[#2a3b14] text-[#d9f99d] border-[#84cc16]'
                : 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
            }`}
          >
            DIN 8P {interconnect.dinRemoteLinked ? 'LINKED' : 'UNLINKED'}
          </button>

          <button
            type="button"
            data-testid="clarion-link-xd-tracks"
            aria-pressed={interconnect.xdTracksToXaChannels}
            onClick={() =>
              patchInterconnect((prev) => ({
                ...prev,
                xdTracksToXaChannels: !prev.xdTracksToXaChannels,
              }))
            }
            className={`px-1.5 py-[1px] text-[7.5px] font-mono font-bold border rounded-[2px] whitespace-nowrap cursor-pointer ${
              interconnect.xdTracksToXaChannels
                ? 'bg-[#453111] text-[#fde68a] border-[#d97706]'
                : 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
            }`}
          >
            XD→XA PISTAS
          </button>

          <button
            type="button"
            data-testid="clarion-link-xd-send-echo"
            aria-pressed={interconnect.xdSendLoopToXaEcho}
            onClick={() =>
              patchInterconnect((prev) => ({
                ...prev,
                xdSendLoopToXaEcho: !prev.xdSendLoopToXaEcho,
              }))
            }
            className={`px-1.5 py-[1px] text-[7.5px] font-mono font-bold border rounded-[2px] whitespace-nowrap cursor-pointer ${
              interconnect.xdSendLoopToXaEcho
                ? 'bg-[#453111] text-[#fde68a] border-[#d97706]'
                : 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
            }`}
          >
            XD SEND→ECHO
          </button>

          <button
            type="button"
            data-testid="clarion-link-xd-mix-aux"
            aria-pressed={interconnect.xdMixOutToXaAux}
            onClick={() =>
              patchInterconnect((prev) => ({
                ...prev,
                xdMixOutToXaAux: !prev.xdMixOutToXaAux,
              }))
            }
            className={`px-1.5 py-[1px] text-[7.5px] font-mono font-bold border rounded-[2px] whitespace-nowrap cursor-pointer ${
              interconnect.xdMixOutToXaAux
                ? 'bg-[#173242] text-[#bae6fd] border-[#38bdf8]'
                : 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
            }`}
          >
            XD MIX→XA AUX
          </button>

          <button
            type="button"
            data-testid="clarion-link-xa-master-xd"
            aria-pressed={interconnect.xaMasterOutToXdRecord}
            onClick={() =>
              patchInterconnect((prev) => ({
                ...prev,
                xaMasterOutToXdRecord: !prev.xaMasterOutToXdRecord,
              }))
            }
            className={`px-1.5 py-[1px] text-[7.5px] font-mono font-bold border rounded-[2px] whitespace-nowrap cursor-pointer ${
              interconnect.xaMasterOutToXdRecord
                ? 'bg-[#173242] text-[#bae6fd] border-[#38bdf8]'
                : 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
            }`}
          >
            XA MASTER→XD REC
          </button>
        </div>
      </div>

      {recordingError && (
        <div
          data-testid="clarion-recording-error"
          role="alert"
          className="bg-[#3a1215] border border-[#dc2626] text-[#fecaca] px-2 py-0.5 rounded-[3px] text-[9.5px] font-mono"
        >
          {recordingError}
        </div>
      )}

      {/* ═══ RACK VERTICAL CON ASAS LATERALES NEGRAS (XD-5500 + XA-5500) ═══ */}
      <div className="flex flex-col gap-1">
        {/* ══════════════════════════════════════════════════════════════════
            UNIDAD 1: CLARION XD-5500 (4-Channel Sound Create Machine)
           ══════════════════════════════════════════════════════════════════ */}
        <div className={`${xdOrderClass} flex items-stretch`}>
          <ClarionRackHandleSide side="left" />

          <section
            data-testid="clarion-xd5500-panel"
            className="flex-1 min-w-0 clarion-xd-faceplate rounded-[3px] overflow-hidden"
          >
            <div
              className={`p-1 grid grid-cols-1 lg:grid-cols-[500px_76px_1fr] gap-1 items-stretch transition-opacity ${
                xd5500.powerOn ? 'opacity-100' : 'opacity-50'
              }`}
            >
              {/* ─── BAHÍA IZQUIERDA XD-5500 (2 SUBCOLUMNAS: CASSETTE+TRANSPORTE | MATRIZ LED+TIMELINE) ─── */}
              <div className="border border-[#5c574e] rounded-[2px] bg-black/[0.04] p-1 grid grid-cols-1 sm:grid-cols-[236px_1fr] gap-1 items-stretch shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]">
                {/* Subcolumna A: POWER + PITCH, Ventana Cassette y Teclas plateadas de Transporte */}
                <div className="flex flex-col justify-between gap-1 min-w-0">
                  {/* Fila superior: POWER + PITCH ±10% */}
                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      data-testid="xd5500-power-btn"
                      aria-pressed={xd5500.powerOn}
                      onClick={() => patchXd((prev) => ({ ...prev, powerOn: !prev.powerOn }))}
                      className="clarion-silver-key px-1.5 py-[2px] text-[7px] font-mono font-extrabold tracking-wider flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          xd5500.powerOn
                            ? 'bg-[#dc2626] shadow-[0_0_5px_rgba(220,38,38,0.9)]'
                            : 'bg-[#451a1a]'
                        }`}
                      />
                      POWER
                    </button>

                    {/* PITCH ±10% Horizontal Fader Slot */}
                    <div className="flex-1 min-w-0 flex items-center gap-1 bg-black/[0.08] border border-[#5e594f] rounded-[2px] px-1 py-[1px]">
                      <span className="text-[6.5px] font-mono font-bold text-[#1d1c19] shrink-0">
                        PITCH
                      </span>
                      <input
                        type="range"
                        aria-label="Pitch XD-5500"
                        data-testid="xd5500-pitch-slider"
                        min={-0.1}
                        max={0.1}
                        step={0.005}
                        value={xd5500.pitchFraction}
                        onChange={(e) =>
                          patchXd((prev) => ({ ...prev, pitchFraction: Number(e.target.value) }))
                        }
                        className="flex-1 min-w-0 accent-[#1f1e1b] cursor-pointer h-2.5"
                      />
                      <button
                        type="button"
                        onClick={() => patchXd((prev) => ({ ...prev, pitchFraction: 0 }))}
                        title="Restablecer pitch nominal 3¾ ips (0.0%)"
                        className="text-[6.5px] font-mono font-bold tabular-nums text-[#191815] w-8 text-right cursor-pointer shrink-0"
                      >
                        {(xd5500.pitchFraction * 100 >= 0 ? '+' : '') +
                          (xd5500.pitchFraction * 100).toFixed(1)}
                        %
                      </button>
                    </div>
                  </div>

                  {/* Ventana física de Cassette XD-5500 */}
                  <ClarionLiveXdCassetteWindow
                    cassette={primaryCassette}
                    initialPositionMeters={transport.positionMeters}
                    initialTransportState={transport.state}
                    subscribeLiveTelemetry={subscribeLiveTelemetry}
                    onDoorClick={onOpenCassetteDialog}
                    title="Abrir diálogo de biblioteca y cintas cassette"
                  />

                  {/* Fila inferior: Conector DIN REMOTE + Teclas plateadas de Transporte */}
                  <div className="flex items-end gap-1">
                    <div className="shrink-0 text-[#1c1b18]">
                      <ClarionDinJack label="REMOTE" linked={interconnect.dinRemoteLinked} />
                    </div>

                    <div className="flex-1 grid grid-cols-8 gap-[2px]">
                      <button
                        type="button"
                        data-testid="xd5500-eject-btn"
                        onClick={onOpenCassetteDialog}
                        title="Eject / Gestión de Cassettes"
                        className="clarion-silver-key py-1 text-[6px] font-mono font-extrabold cursor-pointer"
                      >
                        EJT
                      </button>
                      <button
                        type="button"
                        data-testid="xd5500-rec-btn"
                        onClick={onRecord}
                        className={`clarion-silver-key py-1 text-[6px] font-mono font-extrabold cursor-pointer relative ${
                          xdIsRecording ? 'clarion-silver-key-pressed ring-1 ring-[#dc2626]' : ''
                        }`}
                      >
                        <span
                          className={`block mx-auto mb-[1px] w-2 h-[2px] rounded-full ${
                            xdIsRecording
                              ? 'bg-[#ef4444] shadow-[0_0_5px_#ef4444]'
                              : xdIsRecordWaiting
                              ? 'bg-[#ef4444] case-led-blink'
                              : 'bg-[#7f1d1d]'
                          }`}
                        />
                        REC
                      </button>
                      <button
                        type="button"
                        data-testid="xd5500-rec-ready-btn"
                        aria-pressed={xd5500.punchInArmed || xdIsRecordWaiting || xdIsRecording}
                        onClick={() => {
                          if (
                            liveTransportMeta.state === 'PLAY' ||
                            liveTransportMeta.state === 'RECORD'
                          ) {
                            if (xd5500.punchInArmed) {
                              patchXd((prev) => ({ ...prev, punchInArmed: false }));
                            }
                            (onPunchInOut ?? onRecord)();
                          } else if (
                            liveTransportMeta.state === 'RECORD_READY' ||
                            liveTransportMeta.state === 'RECORD_PAUSE'
                          ) {
                            if (xd5500.punchInArmed) {
                              patchXd((prev) => ({ ...prev, punchInArmed: false }));
                            }
                            onStop();
                          } else {
                            if (xd5500.punchInArmed) {
                              patchXd((prev) => ({ ...prev, punchInArmed: false }));
                            }
                            onRecordReady();
                          }
                        }}
                        title="Espera de grabación / Punch-In"
                        className={`clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer ${
                          xd5500.punchInArmed || xdIsRecordWaiting ? 'clarion-silver-key-pressed' : ''
                        }`}
                      >
                        <span
                          className={`block mx-auto mb-[1px] w-2 h-[2px] rounded-full ${
                            xd5500.punchInArmed || xdIsRecordWaiting ? 'bg-[#f59e0b]' : 'bg-[#6b4e16]'
                          }`}
                        />
                        PNCH
                      </button>
                      <button
                        type="button"
                        data-testid="xd5500-pause-btn"
                        onClick={onPause}
                        className={`clarion-silver-key py-1 text-[6px] font-mono font-extrabold cursor-pointer ${
                          xdIsPaused ? 'clarion-silver-key-pressed ring-1 ring-[#ca8a04]' : ''
                        }`}
                      >
                        PSE
                      </button>
                      <button
                        type="button"
                        data-testid="xd5500-rew-btn"
                        onClick={onRewind}
                        className={`clarion-silver-key py-1 text-[6px] font-mono font-extrabold cursor-pointer ${
                          xdIsRew ? 'clarion-silver-key-pressed ring-1 ring-[#2563eb]' : ''
                        }`}
                      >
                        REW
                      </button>
                      <button
                        type="button"
                        data-testid="xd5500-stop-btn"
                        onClick={onStop}
                        className="clarion-silver-key py-1 text-[6px] font-mono font-extrabold cursor-pointer"
                      >
                        STOP
                      </button>
                      <button
                        type="button"
                        data-testid="xd5500-play-btn"
                        onClick={onPlay}
                        className={`clarion-silver-key py-1 text-[6px] font-mono font-extrabold cursor-pointer ${
                          xdIsPlaying ? 'clarion-silver-key-pressed ring-1 ring-[#65a30d]' : ''
                        }`}
                      >
                        <span
                          className={`block mx-auto mb-[1px] w-2 h-[2px] rounded-full ${
                            xdIsPlaying ? 'bg-[#84cc16] shadow-[0_0_5px_#84cc16]' : 'bg-[#365314]'
                          }`}
                        />
                        PLAY
                      </button>
                      <button
                        type="button"
                        data-testid="xd5500-ff-btn"
                        onClick={onFastForward}
                        className={`clarion-silver-key py-1 text-[6px] font-mono font-extrabold cursor-pointer ${
                          xdIsFf ? 'clarion-silver-key-pressed ring-1 ring-[#2563eb]' : ''
                        }`}
                      >
                        FF
                      </button>
                    </div>
                  </div>
                </div>

                {/* Subcolumna B: Matriz LED + Contador 000 + Línea de tiempo integrada */}
                <div className="flex flex-col justify-between gap-1 min-w-0">
                  {/* Matriz oscura empotrada con botones LED lima/ámbar + Contador mecánico 000 */}
                  <div className="clarion-dark-bay rounded-[2px] p-1 flex flex-col gap-1">
                    {/* Contador mecánico de 3 dígitos + Reset / Memory en fila superior */}
                    <div className="flex items-center justify-between gap-1 bg-[#0a0b0e] border border-[#2d313a] rounded-[2px] px-1 py-[2px]">
                      <div className="flex items-center gap-1">
                        <span className="text-[6px] font-mono text-[#94a3b8]">CNT</span>
                        <ClarionLiveXdCounter
                          initialPositionMeters={transport.positionMeters}
                          initialZeroReferenceMeters={transport.zeroReferenceMeters}
                          subscribeLiveTelemetry={subscribeLiveTelemetry}
                        />
                      </div>
                      <div className="flex items-center gap-[2px]">
                        <button
                          type="button"
                          onClick={onResetCounter}
                          className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#1d2027] hover:bg-[#2b303a] text-[#d5dce6] border border-[#323845] rounded-[1px] cursor-pointer"
                        >
                          RST
                        </button>
                        <button
                          type="button"
                          onClick={onZeroReturn}
                          className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#1d2027] hover:bg-[#2b303a] text-[#d5dce6] border border-[#323845] rounded-[1px] cursor-pointer"
                        >
                          RTZ
                        </button>
                        <button
                          type="button"
                          onClick={onSetMemory}
                          className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#1d2027] hover:bg-[#2b303a] text-[#d5dce6] border border-[#323845] rounded-[1px] cursor-pointer"
                        >
                          M SET
                        </button>
                        <button
                          type="button"
                          onClick={
                            liveTransportMeta.hasMemory ? onSearchMemory : onClearMemory
                          }
                          className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#1d2027] hover:bg-[#2b303a] text-[#d5dce6] border border-[#323845] rounded-[1px] cursor-pointer"
                        >
                          M FND
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-4 gap-[3px]">
                      <ClarionLedBarKey
                        testId="xd5500-dolby-b-toggle"
                        label="DOLBY NR"
                        active={xd5500.dolbyBEnabled}
                        ledColor="green"
                        onClick={() =>
                          patchXd((prev) => ({ ...prev, dolbyBEnabled: !prev.dolbyBEnabled }))
                        }
                      />
                      <ClarionLedBarKey
                        testId="xd5500-mix-down-toggle"
                        label="MIX DOWN"
                        active={xd5500.mixDownEnabled}
                        ledColor="amber"
                        onClick={() =>
                          patchXd((prev) => ({ ...prev, mixDownEnabled: !prev.mixDownEnabled }))
                        }
                      />
                      <ClarionLedBarKey
                        testId="xd5500-line-mode-toggle"
                        label="LINE"
                        active={xd5500.lineModeEnabled}
                        ledColor="cyan"
                        onClick={() =>
                          patchXd((prev) => ({ ...prev, lineModeEnabled: !prev.lineModeEnabled }))
                        }
                      />
                      <ClarionLedBarKey
                        testId="xd5500-memory-stop-toggle"
                        label="MEM STOP"
                        active={xd5500.memoryStopEnabled}
                        ledColor="green"
                        onClick={() =>
                          patchXd((prev) => ({
                            ...prev,
                            memoryStopEnabled: !prev.memoryStopEnabled,
                          }))
                        }
                      />
                    </div>

                    <div className="grid grid-cols-6 gap-[2px]">
                      {(
                        [
                          { id: 'mix' as Xd5500MonitorSelect, label: 'MIX' },
                          { id: 1 as Xd5500MonitorSelect, label: '1' },
                          { id: 2 as Xd5500MonitorSelect, label: '2' },
                          { id: 3 as Xd5500MonitorSelect, label: '3' },
                          { id: 4 as Xd5500MonitorSelect, label: '4' },
                          { id: 'off' as Xd5500MonitorSelect, label: 'OFF' },
                        ] as const
                      ).map((opt) => (
                        <ClarionLedBarKey
                          key={String(opt.id)}
                          testId={`xd5500-monitor-${String(opt.id)}`}
                          label={opt.label}
                          active={xd5500.monitorSelect === opt.id}
                          ledColor="green"
                          onClick={() =>
                            patchXd((prev) => ({ ...prev, monitorSelect: opt.id }))
                          }
                        />
                      ))}
                    </div>
                  </div>

                  {/* Línea visual de transporte, pistas y loop (XD-5500) compactada dentro de la bahía */}
                  <TapeTimelinePanel
                    cassette={primaryCassette}
                    transport={transport}
                    subscribeLiveTelemetry={subscribeLiveTelemetry}
                    tracks={tracks}
                    signalActivity={signalActivity}
                    loop={loop}
                    loopError={loopError}
                    nominalSpeedMetersPerSec={CLARION_5500_CONFIG.xd5500.tapeSpeed.nominalSpeedMetersPerSec}
                    counterDigits={3}
                    formatCounterText={computeCounter3Digits}
                    onSeekMeters={onSeekMeters}
                    onSetLoopIn={onSetLoopIn}
                    onSetLoopOut={onSetLoopOut}
                    onClearLoop={onClearLoop}
                    onToggleLoop={onToggleLoop}
                    variant="clarion"
                  />
                </div>
              </div>

              {/* ─── FRANJA CENTRAL ESTRECHA XD-5500: LOGO + PHONES + OUTPUT MASTER FADER + PHONES JACK ─── */}
              <div className="flex flex-row lg:flex-col items-center justify-between py-0.5 px-1 border border-[#5c574e] lg:border-y-0 lg:border-x rounded-[2px] lg:rounded-none gap-0.5">
                <div className="flex flex-col items-center text-center leading-none">
                  <span className="font-display font-extrabold text-[10px] tracking-[0.12em] text-[#181715]">
                    Clarion
                  </span>
                  <span className="font-mono font-bold text-[6.5px] text-[#2a2823] tracking-wider">
                    XD-5500
                  </span>
                </div>

                <RotaryKnob
                  label="PHONES"
                  value={xd5500.phonesLevel}
                  min={0}
                  max={1}
                  defaultValue={0.7}
                  step={0.01}
                  size="xs"
                  capColor="dark"
                  formatValue={(v) => (v * 10).toFixed(1)}
                  onChange={(v) => {
                    patchXd((prev) => ({ ...prev, phonesLevel: v }));
                    onSetPhonesLevel(Math.max(v, xa5500.phonesLevel));
                  }}
                />

                <div className="w-full max-w-[64px]">
                  <LinearFader
                    label="OUT MST"
                    value={xd5500.outputMasterLevel}
                    defaultValue={0.8}
                    compact
                    onChange={(v) => patchXd((prev) => ({ ...prev, outputMasterLevel: v }))}
                  />
                </div>

                <ClarionQuarterInchJack label="PHONES" />
              </div>

              {/* ─── 4 TIRAS VERTICALES DE CANAL XD-5500 (1, 2, 3, 4) — MEDIDOR Y FADER EN PARALELO ─── */}
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-[#5a554c] border border-[#5c574e] rounded-[2px]">
                {xd5500.channels.map((ch, idx) => {
                  const isRec = ch.mode === 'rec';
                  const isSend = ch.mode === 'send';
                  const hasTrackAudio = (telemetry.trackLevels[idx] ?? 0) > 0.001;
                  const mixerCh = channels[idx];
                  const activeDeviceId = mixerCh?.audioInputDeviceId ?? 'default';
                  const activeInputCh = mixerCh?.audioInputChannel ?? ch.channelNumber;
                  const defaultAliasDev =
                    activeDeviceId === 'default'
                      ? audioInputDevices.find(
                          (d) =>
                            !d.isVirtual &&
                            (d.deviceId === 'default' || d.aliasedDeviceIds?.includes('default'))
                        )
                      : undefined;
                  const defaultChLimit = Math.max(
                    1,
                    defaultAliasDev?.channelCount ?? availablePhysicalInputs ?? 2
                  );
                  const resolvedInputCh =
                    activeDeviceId === 'default' && activeInputCh > defaultChLimit
                      ? ((activeInputCh - 1) % defaultChLimit) + 1
                      : activeInputCh;
                  const selectorModel = buildChannelInputSelectorModel({
                    audioInputDevices,
                    audioInputDeviceId: activeDeviceId,
                    audioInputChannel: resolvedInputCh,
                    defaultChannelFallback: ch.channelNumber,
                    availablePhysicalInputs,
                    includeTestSynth: true,
                  });
                  return (
                    <div
                      key={ch.channelNumber}
                      data-testid={`xd5500-channel-${ch.channelNumber}`}
                      className="p-1 flex flex-col items-center justify-between gap-1 bg-black/[0.02]"
                    >
                      {/* Cabecera de canal: Número + estado + botón WAV */}
                      <div className="w-full flex items-center justify-between gap-0.5">
                        <span className="px-1 py-[1px] text-[8.5px] font-mono font-extrabold bg-[#1c1b18] text-[#f4f1ea] rounded-[1px] leading-none">
                          {ch.channelNumber}
                        </span>
                        <span
                          className={`text-[6px] font-mono font-bold px-1 py-[1px] rounded-[1px] border leading-none ${
                            isRec
                              ? 'bg-[#7f1d1d] text-[#fecaca] border-[#dc2626]'
                              : isSend
                              ? 'bg-[#78350f] text-[#fde68a] border-[#d97706]'
                              : hasTrackAudio
                              ? 'bg-[#1a2e05] text-[#d9f99d] border-[#65a30d]'
                              : 'bg-black/10 text-[#262420] border-[#59544b]'
                          }`}
                        >
                          {isRec ? 'REC' : isSend ? 'SEND' : hasTrackAudio ? 'TAPE' : 'PLAY'}
                        </span>
                        <input
                          ref={(el) => {
                            trackImportInputRefs.current[idx] = el;
                          }}
                          type="file"
                          accept=".wav,.mp3,.flac,audio/wav,audio/mpeg,audio/flac"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) onImportAudioFile(idx, f);
                            e.currentTarget.value = '';
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => trackImportInputRefs.current[idx]?.click()}
                          title={`Importar WAV/MP3/FLAC a pista ${ch.channelNumber} del XD-5500`}
                          className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#2c2a26] hover:bg-[#3b3833] text-[#f0ede5] border border-[#1a1917] rounded-[1px] cursor-pointer leading-none"
                        >
                          WAV
                        </button>
                      </div>

                      {/* Selector independiente de entrada de audio física / virtual (AudioInputCatalog) */}
                      <div className="w-full flex items-center gap-[2px]">
                        <select
                          aria-label={`Fuente física XD-5500 Canal ${ch.channelNumber}`}
                          data-testid={`xd5500-ch-${ch.channelNumber}-audio-input-select`}
                          value={selectorModel.selectedValue}
                          onPointerDown={onEnsureAudioDevices}
                          onMouseDown={onEnsureAudioDevices}
                          onFocus={onEnsureAudioDevices}
                          title={
                            selectorModel.activePhysicalDescriptor?.label ??
                            `Fuente física Canal ${ch.channelNumber}`
                          }
                          onChange={(e) => {
                            const parsed = parseChannelInputSelectorValue(e.target.value);
                            if (!parsed) return;
                            onChannelAudioInputChange(idx, parsed.deviceId, parsed.inputChannel);
                          }}
                          className="flex-1 min-w-0 h-[15px] bg-[#191815] text-[#f0ece3] border border-[#3e3a33] rounded-[2px] px-0.5 py-0 text-[6px] font-mono cursor-pointer truncate"
                        >
                          {selectorModel.options.map((opt) => (
                            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {selectorModel.isVirtual ? (
                          <button
                            type="button"
                            onClick={() =>
                              onTriggerSynthNote(220 * Math.pow(1.12246, idx * 2))
                            }
                            className="px-1 h-[15px] rounded-[2px] bg-[#b45309] hover:bg-[#d97706] text-[#fffbeb] border border-[#1a1917] text-[6px] font-mono font-bold cursor-pointer shrink-0 leading-none"
                            title="Disparar nota de prueba"
                          >
                            Nota
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={onDetectAudioDevices}
                            className="px-1 h-[15px] rounded-[2px] bg-[#2c2a26] hover:bg-[#3b3833] text-[#f0ece3] border border-[#1a1917] text-[6px] font-mono cursor-pointer shrink-0 leading-none"
                            title="Detectar o conectar interfaz de audio"
                          >
                            Placa
                          </button>
                        )}
                      </div>

                      {/* Selectores mutuamente excluyentes REC / PLAY / SEND con barra LED */}
                      <div className="w-full clarion-dark-bay rounded-[2px] p-[2px] grid grid-cols-3 gap-[2px]">
                        {(
                          [
                            { id: 'rec' as Xd5500ChannelMode, label: 'REC', led: 'red' as const },
                            { id: 'play' as Xd5500ChannelMode, label: 'PLAY', led: 'green' as const },
                            { id: 'send' as Xd5500ChannelMode, label: 'SEND', led: 'amber' as const },
                          ] as const
                        ).map((m) => (
                          <ClarionLedBarKey
                            key={m.id}
                            testId={`xd5500-ch-${ch.channelNumber}-mode-${m.id}`}
                            label={m.label}
                            active={ch.mode === m.id}
                            ledColor={m.led}
                            blink={m.id === 'rec' && xdIsRecordWaiting && !xdIsRecording}
                            title={
                              m.id === 'rec'
                                ? 'Prepara la pista para grabación (excluyente; 2 cabezales sin simul-sync)'
                                : m.id === 'send'
                                ? 'Envía pista hacia procesamiento externo / Echo XA-5500'
                                : 'Reproduce pista de cinta'
                            }
                            onClick={() => handleXdChannelUpdate(idx, { mode: m.id })}
                          />
                        ))}
                      </div>

                      {/* Fader horizontal PAN (igual que en la foto real del XD-5500) */}
                      <ClarionPanSlider
                        channelNumber={ch.channelNumber}
                        value={ch.pan}
                        onChange={(v) => handleXdChannelUpdate(idx, { pan: v })}
                      />

                      {/* Bloque principal paralelo: Medidor 12-seg + Jack/GAIN | Fader + Rail Marcador */}
                      <div className="w-full flex items-stretch justify-between gap-1">
                        {/* Columna izquierda: Medidor LED 12 seg + Jack IN + GAIN LO/NR */}
                        <div className="flex flex-col items-center justify-between gap-1 shrink-0">
                          <ClarionLiveXd12SegMeter
                            channelNumber={ch.channelNumber}
                            channelIdx={idx}
                            initialLevel={telemetry.clarionTelemetry?.xd12SegLevels[idx] ?? 0}
                            initialPeak={telemetry.clarionTelemetry?.xd12SegPeaks[idx] ?? 0}
                            subscribeLiveTelemetry={subscribeLiveTelemetry}
                          />

                          <div className="w-full flex flex-col items-center gap-[2px] pt-0.5 border-t border-[#5f5a51]">
                            <div className="flex items-center gap-1">
                              <ClarionQuarterInchJack label={`IN ${ch.channelNumber}`} />
                              <div className="flex flex-col items-center gap-[1px]">
                                <span className="text-[5.5px] font-mono font-bold text-[#25231e] leading-none">
                                  GAIN
                                </span>
                                <div className="flex flex-col border border-[#2d2b26] rounded-[1px] overflow-hidden bg-[#1a1917]">
                                  {(['low', 'normal'] as const).map((gm) => (
                                    <button
                                      key={gm}
                                      type="button"
                                      data-testid={`xd5500-ch-${ch.channelNumber}-gain-${gm}`}
                                      aria-pressed={ch.gainMode === gm}
                                      onClick={() => handleXdChannelUpdate(idx, { gainMode: gm })}
                                      className={`px-1 py-0 text-[6px] font-mono font-bold uppercase cursor-pointer leading-tight ${
                                        ch.gainMode === gm
                                          ? 'bg-[#d9d5cb] text-[#181714]'
                                          : 'bg-[#1a1917] text-[#9ca3af]'
                                      }`}
                                    >
                                      {gm === 'low' ? 'LO' : 'NR'}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Columna derecha: Fader vertical Input/Output + Rail paralelo de Marcador Físico */}
                        <div className="flex-1 min-w-0 flex items-center justify-center gap-0.5">
                          <div className="flex-1 min-w-0 relative">
                            <LinearFader
                              label={isRec ? 'IN LVL' : isSend ? 'SEND' : 'OUT'}
                              value={ch.inputOutputLevel}
                              defaultValue={0.78}
                              compact
                              onChange={(v) => handleXdChannelUpdate(idx, { inputOutputLevel: v })}
                            />
                            {ch.positionMarker !== null && (
                              <div
                                data-testid={`xd5500-ch-${ch.channelNumber}-marker-line`}
                                title={`Marcador físico en ${(ch.positionMarker * 10).toFixed(1)}`}
                                style={{
                                  top: `${(1 - ch.positionMarker) * 86 + 6}%`,
                                }}
                                className="pointer-events-none absolute left-0 right-0 h-[2px] bg-[#f59e0b] shadow-[0_0_4px_rgba(245,158,11,0.9)]"
                              />
                            )}
                          </div>

                          {/* Rail visual del marcador físico + botón MARCAR */}
                          <div className="flex flex-col items-center gap-0.5 shrink-0">
                            <div className="relative w-[10px] h-[94px] bg-[#161513] border border-[#4a453d] rounded-full flex items-center justify-center">
                              {ch.positionMarker !== null && (
                                <span
                                  style={{
                                    bottom: `calc(${ch.positionMarker * 100}% - 4px)`,
                                  }}
                                  className="absolute left-1/2 -translate-x-1/2 w-[12px] h-[7px] bg-[#f59e0b] border border-[#1a1408] rounded-[1px]"
                                />
                              )}
                            </div>
                            <button
                              type="button"
                              data-testid={`xd5500-ch-${ch.channelNumber}-marker-btn`}
                              onClick={() =>
                                handleXdChannelUpdate(idx, {
                                  positionMarker:
                                    ch.positionMarker === null ? ch.inputOutputLevel : null,
                                })
                              }
                              title="Fijar o quitar marcador físico de posición"
                              className={`px-1 py-0 text-[5.5px] font-mono font-bold border rounded-[1px] cursor-pointer leading-tight ${
                                ch.positionMarker !== null
                                  ? 'bg-[#d97706] text-[#170c02] border-[#92400e]'
                                  : 'bg-[#2c2a26] text-[#e5e1d8] border-[#1b1a17]'
                              }`}
                            >
                              {ch.positionMarker !== null
                                ? `MK ${(ch.positionMarker * 10).toFixed(1)}`
                                : 'MK'}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          <ClarionRackHandleSide side="right" />
        </div>

        {/* ══════════════════════════════════════════════════════════════════
            UNIDAD 2: CLARION XA-5500 (Hybrid Multi Mixing Machine)
           ══════════════════════════════════════════════════════════════════ */}
        <div className={`${xaOrderClass} flex items-stretch`}>
          <ClarionRackHandleSide side="left" />

          <section
            data-testid="clarion-xa5500-panel"
            className="flex-1 min-w-0 clarion-xa-faceplate rounded-[3px] overflow-hidden"
          >
            <div
              className={`p-1 flex flex-col gap-1 transition-opacity ${
                xa5500.powerOn ? 'opacity-100' : 'opacity-50'
              }`}
            >
              {/* CUERPO PRINCIPAL XA-5500: COLUMNA IZQUIERDA (DECK ESTÉREO + SLIDERS + PULSADORES) | COLUMNA DERECHA (MASTER + 4 CANALES) */}
              <div className="grid grid-cols-1 lg:grid-cols-[442px_1fr] gap-1 items-stretch">
                {/* ─── COLUMNA IZQUIERDA XA-5500 ─── */}
                <div className="flex flex-col justify-between gap-1 min-w-0">
                  {/* 1. STEREO MASTER DECK (2 SUBCOLUMNAS COMPACTAS) */}
                  <div
                    data-testid="xa5500-stereo-deck-section"
                    className="flex gap-1 border border-[#322f2a] rounded-[2px] bg-black/10 p-1"
                  >
                    {/* Franja extrema izquierda: POWER, DOLBY B, SPEED, REMOTE DIN */}
                    <div className="w-[38px] shrink-0 flex flex-col items-center justify-between border-r border-[#33302a] pr-1 py-0.5">
                      <div className="flex flex-col items-center gap-1 w-full">
                        <button
                          type="button"
                          data-testid="xa5500-power-btn"
                          aria-pressed={xa5500.powerOn}
                          onClick={() => patchXa((prev) => ({ ...prev, powerOn: !prev.powerOn }))}
                          className="clarion-silver-key w-full py-0.5 text-[6px] font-mono font-extrabold flex flex-col items-center gap-0.5 cursor-pointer"
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              xa5500.powerOn
                                ? 'bg-[#dc2626] shadow-[0_0_5px_rgba(220,38,38,0.9)]'
                                : 'bg-[#451a1a]'
                            }`}
                          />
                          PWR
                        </button>

                        <ClarionLedBarKey
                          testId="xa5500-deck-dolby-toggle"
                          label="DOLBY"
                          active={xa5500.stereoDeck.dolbyBEnabled}
                          ledColor="green"
                          onClick={() =>
                            patchXa((prev) => ({
                              ...prev,
                              stereoDeck: {
                                ...prev.stereoDeck,
                                dolbyBEnabled: !prev.stereoDeck.dolbyBEnabled,
                              },
                            }))
                          }
                          className="w-full"
                        />

                        <div className="flex flex-col gap-[2px] w-full">
                          <span className="text-[5.5px] font-mono text-center text-[#d6d0c4] leading-none">
                            SPD
                          </span>
                          {([1.875, 3.75] as const).map((ips) => (
                            <button
                              key={ips}
                              type="button"
                              data-testid={`xa5500-deck-speed-${ips === 1.875 ? 'normal' : 'double'}`}
                              aria-pressed={xa5500.stereoDeck.tapeSpeedIps === ips}
                              onClick={() =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: { ...prev.stereoDeck, tapeSpeedIps: ips },
                                }))
                              }
                              className={`py-[1px] text-[6px] font-mono font-bold border rounded-[1px] cursor-pointer leading-tight ${
                                xa5500.stereoDeck.tapeSpeedIps === ips
                                  ? 'bg-[#8cc63f] text-[#101805] border-[#a3e635]'
                                  : 'bg-[#1a1b1f] text-[#a3acb9] border-[#2e3138]'
                              }`}
                            >
                              {ips === 1.875 ? '1⅞' : '3¾'}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="text-[#e8e4db]">
                        <ClarionDinJack label="REMOTE" linked={interconnect.dinRemoteLinked} />
                      </div>
                    </div>

                    {/* Subcolumnas del Deck Estéreo */}
                    <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-[188px_1fr] gap-1 items-stretch">
                      {/* Subcolumna 1: Medidores L/R, Contador, Selectores Cinta + MPX/APC + Pitch */}
                      <div className="flex flex-col justify-between gap-1 min-w-0">
                        <div className="clarion-dark-bay rounded-[2px] p-1 flex flex-col gap-1">
                          <div className="flex items-center justify-between border-b border-[#25282f] pb-0.5">
                            <div className="flex items-baseline gap-1">
                              <span className="font-display font-extrabold text-[10px] tracking-[0.08em] text-[#f5f3ec]">
                                Clarion
                              </span>
                              <span className="font-mono font-bold text-[7.5px] text-[#cbd5e1]">
                                XA-5500
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              <span className="text-[6px] font-mono text-[#8cc63f] tabular-nums">
                                {liveClarionFlags.xaApcActive
                                  ? 'APC...'
                                  : `${liveClarionFlags.xaApcDetectedGaps}P`}
                              </span>
                              <ClarionLiveXaCounter
                                initialPositionMeters={stereoDeckTransport.positionMeters}
                                initialZeroReferenceMeters={stereoDeckTransport.zeroReferenceMeters}
                                subscribeLiveTelemetry={subscribeLiveTelemetry}
                              />
                            </div>
                          </div>

                          {/* Medidor Stereo Deck L/R Horizontal LED */}
                          <ClarionLiveXaStereoMeters
                            initialMeters={
                              telemetry.clarionTelemetry?.xaStereoDeckMeters ?? IDLE_STEREO_DECK_METERS
                            }
                            subscribeLiveTelemetry={subscribeLiveTelemetry}
                          />
                        </div>

                        <div className="clarion-dark-bay rounded-[2px] p-1 flex flex-col gap-1">
                          <div className="grid grid-cols-4 gap-[2px]">
                            {TAPE_SELECTOR_OPTIONS.map((opt) => (
                              <ClarionLedBarKey
                                key={opt.id}
                                testId={`xa5500-deck-tape-${opt.id}`}
                                label={opt.label}
                                active={xa5500.stereoDeck.tapeSelector === opt.id}
                                ledColor="green"
                                title={`${opt.label} · ${opt.eqLabel}`}
                                onClick={() =>
                                  patchXa((prev) => ({
                                    ...prev,
                                    stereoDeck: {
                                      ...prev.stereoDeck,
                                      tapeSelector: opt.id,
                                      formulationId: opt.formulationId,
                                    },
                                  }))
                                }
                              />
                            ))}
                          </div>

                          <div className="grid grid-cols-4 gap-[2px]">
                            <ClarionLedBarKey
                              testId="xa5500-deck-mpx-toggle"
                              label="MPX 19k"
                              active={xa5500.stereoDeck.mpxFilterEnabled}
                              ledColor="cyan"
                              title="Filtro MPX 19 kHz para supresión de tono piloto FM"
                              onClick={() =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: {
                                    ...prev.stereoDeck,
                                    mpxFilterEnabled: !prev.stereoDeck.mpxFilterEnabled,
                                  },
                                }))
                              }
                            />
                            <ClarionLedBarKey
                              testId="xa5500-deck-rec-mute-toggle"
                              label="REC MUTE"
                              active={xa5500.stereoDeck.recordMuteActive}
                              ledColor="red"
                              title="Record Mute: inserción de silencio para pausas APC"
                              onClick={() =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: {
                                    ...prev.stereoDeck,
                                    recordMuteActive: !prev.stereoDeck.recordMuteActive,
                                  },
                                }))
                              }
                            />
                            <ClarionLedBarKey
                              testId="xa5500-deck-monitor-toggle"
                              label="MON DECK"
                              active={xa5500.stereoDeck.monitorFromDeck}
                              ledColor="amber"
                              onClick={() =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: {
                                    ...prev.stereoDeck,
                                    monitorFromDeck: !prev.stereoDeck.monitorFromDeck,
                                  },
                                }))
                              }
                            />
                            <select
                              aria-label="Selector APC 12 posiciones"
                              data-testid="xa5500-deck-apc-select"
                              value={xa5500.stereoDeck.apcTargetIndex}
                              onChange={(e) => {
                                const target = Number(e.target.value);
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: { ...prev.stereoDeck, apcTargetIndex: target },
                                }));
                                onDispatchStereoDeckCommand('apc', target);
                              }}
                              className="bg-[#0e1014] text-[#e5e7eb] border border-[#343844] rounded-[2px] px-0.5 py-0 text-[6px] font-mono font-bold cursor-pointer"
                            >
                              <option value={0}>APC OFF</option>
                              {Array.from({ length: 12 }, (_, i) => i + 1).map((pos) => (
                                <option key={pos} value={pos}>
                                  PROG {pos}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="flex items-center gap-1">
                            <select
                              aria-label="Fuente de grabación del deck estéreo XA-5500"
                              data-testid="xa5500-deck-rec-source"
                              value={xa5500.stereoDeck.recordSource}
                              onChange={(e) =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: {
                                    ...prev.stereoDeck,
                                    recordSource: e.target.value as Xa5500StereoDeckRecordSource,
                                  },
                                }))
                              }
                              className="bg-[#0b0d11] text-[#e2e8f0] border border-[#2f3542] rounded-[2px] px-0.5 py-0 text-[6px] font-mono cursor-pointer shrink-0"
                            >
                              <option value="mixer-stereo">MIX L/R</option>
                              <option value="xd-mix-out">XD MIX</option>
                            </select>
                            <input
                              type="range"
                              aria-label="Pitch Deck Estéreo XA-5500"
                              data-testid="xa5500-deck-pitch-slider"
                              min={-0.15}
                              max={0.15}
                              step={0.005}
                              value={xa5500.stereoDeck.pitchFraction}
                              onChange={(e) =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: {
                                    ...prev.stereoDeck,
                                    pitchFraction: Number(e.target.value),
                                  },
                                }))
                              }
                              className="flex-1 min-w-0 accent-[#8cc63f] cursor-pointer h-2.5"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: { ...prev.stereoDeck, pitchFraction: 0 },
                                }))
                              }
                              className="text-[6px] font-mono font-bold tabular-nums text-[#a3e635] w-7 text-right cursor-pointer shrink-0"
                            >
                              {(xa5500.stereoDeck.pitchFraction * 100 >= 0 ? '+' : '') +
                                (xa5500.stereoDeck.pitchFraction * 100).toFixed(0)}
                              %
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Subcolumna 2: 2º Cassette, Botones C-60/C-90/EXP/IMP, Knobs REC/PB, Teclas Transporte */}
                      <div className="flex flex-col justify-between gap-1 min-w-0">
                        <ClarionLiveXaCassetteWindow
                          cassette={secondaryCassette}
                          initialPositionMeters={stereoDeckTransport.positionMeters}
                          initialTransportState={stereoDeckTransport.state}
                          subscribeLiveTelemetry={subscribeLiveTelemetry}
                        />

                        <div className="flex items-center justify-between gap-1">
                          <div className="grid grid-cols-2 gap-[2px]">
                            <input
                              ref={secondaryImportRef}
                              type="file"
                              accept=".json,application/json"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void handleImportSecondaryFile(f);
                                e.currentTarget.value = '';
                              }}
                            />
                            <button
                              type="button"
                              data-testid="xa5500-deck-new-c60"
                              onClick={() => {
                                onInsertNewBlankSecondaryCassette({
                                  label: 'XA-5500 Master C-60',
                                  formulationId: xa5500.stereoDeck.formulationId,
                                  lengthCode: 'C-60',
                                });
                                setDeckNotice('Cassette estéreo virgen C-60 insertado.');
                              }}
                              className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#191815] rounded-[1px] cursor-pointer"
                            >
                              C-60
                            </button>
                            <button
                              type="button"
                              data-testid="xa5500-deck-new-c90"
                              onClick={() => {
                                onInsertNewBlankSecondaryCassette({
                                  label: 'XA-5500 Master C-90',
                                  formulationId: xa5500.stereoDeck.formulationId,
                                  lengthCode: 'C-90',
                                });
                                setDeckNotice('Cassette estéreo virgen C-90 insertado.');
                              }}
                              className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#191815] rounded-[1px] cursor-pointer"
                            >
                              C-90
                            </button>
                            <button
                              type="button"
                              data-testid="xa5500-deck-export-json"
                              onClick={handleExportSecondaryCassette}
                              className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#191815] rounded-[1px] cursor-pointer"
                            >
                              EXP
                            </button>
                            <button
                              type="button"
                              data-testid="xa5500-deck-import-json"
                              onClick={() => secondaryImportRef.current?.click()}
                              className="px-1 py-[1px] text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#191815] rounded-[1px] cursor-pointer"
                            >
                              IMP
                            </button>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <RotaryKnob
                              label="REC"
                              value={xa5500.stereoDeck.recLevel}
                              min={0}
                              max={1}
                              defaultValue={0.75}
                              step={0.01}
                              size="xs"
                              capColor="red"
                              darkPanel
                              formatValue={(v) => (v * 10).toFixed(1)}
                              onChange={(v) =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: { ...prev.stereoDeck, recLevel: v },
                                }))
                              }
                            />
                            <RotaryKnob
                              label="PB"
                              value={xa5500.stereoDeck.playLevel}
                              min={0}
                              max={1}
                              defaultValue={0.8}
                              step={0.01}
                              size="xs"
                              capColor="dark"
                              darkPanel
                              formatValue={(v) => (v * 10).toFixed(1)}
                              onChange={(v) =>
                                patchXa((prev) => ({
                                  ...prev,
                                  stereoDeck: { ...prev.stereoDeck, playLevel: v },
                                }))
                              }
                            />
                          </div>
                        </div>

                        {deckNotice && (
                          <div className="text-[6.5px] font-mono text-[#d9f99d] bg-[#1a2210] border border-[#4d7c0f] rounded-[2px] px-1 py-[1px] flex items-center justify-between">
                            <span className="truncate">{deckNotice}</span>
                            <button
                              type="button"
                              onClick={() => setDeckNotice(null)}
                              className="text-[#a3e635] hover:text-white cursor-pointer ml-1"
                            >
                              ✕
                            </button>
                          </div>
                        )}

                        <div className="grid grid-cols-8 gap-[2px]">
                          <button
                            type="button"
                            data-testid="xa5500-deck-rec-btn"
                            onClick={() => onDispatchStereoDeckCommand('record')}
                            className={`clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer ${
                              deckIsRec ? 'clarion-silver-key-pressed ring-1 ring-[#dc2626]' : ''
                            }`}
                          >
                            REC
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-deck-pause-btn"
                            onClick={() => onDispatchStereoDeckCommand('pause')}
                            className={`clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer ${
                              deckIsPause ? 'clarion-silver-key-pressed ring-1 ring-[#eab308]' : ''
                            }`}
                          >
                            PSE
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-deck-rew-btn"
                            onClick={() => onDispatchStereoDeckCommand('rewind')}
                            className={`clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer ${
                              deckIsRew ? 'clarion-silver-key-pressed ring-1 ring-[#2563eb]' : ''
                            }`}
                          >
                            REW
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-deck-stop-btn"
                            onClick={() => onDispatchStereoDeckCommand('stop')}
                            className="clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer"
                          >
                            STP
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-deck-play-btn"
                            onClick={() => onDispatchStereoDeckCommand('play')}
                            className={`clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer ${
                              deckIsPlay ? 'clarion-silver-key-pressed ring-1 ring-[#65a30d]' : ''
                            }`}
                          >
                            PLY
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-deck-ff-btn"
                            onClick={() => onDispatchStereoDeckCommand('fastForward')}
                            className={`clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer ${
                              deckIsFf ? 'clarion-silver-key-pressed ring-1 ring-[#2563eb]' : ''
                            }`}
                          >
                            FF
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-deck-rtz-btn"
                            onClick={() => onDispatchStereoDeckCommand('zeroReturn')}
                            className="clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer"
                          >
                            RTZ
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-deck-zero-btn"
                            onClick={() => onDispatchStereoDeckCommand('resetZeroCounter')}
                            className="clarion-silver-key py-1 text-[5.5px] font-mono font-extrabold cursor-pointer"
                          >
                            000
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 2. BANCOS DE SLIDERS VERTICALES (7-Band Graphic EQ · Analog Echo · Rhythm) */}
                  <div className="grid grid-cols-1 sm:grid-cols-[1.52fr_0.96fr_0.66fr] gap-1 border border-[#322f2a] rounded-[2px] bg-black/15 p-1">
                    {/* 1. 7-Band Graphic EQ */}
                    <div
                      data-testid="xa5500-graphic-eq-section"
                      className="flex flex-col justify-between gap-0.5 border-b sm:border-b-0 sm:border-r border-[#33302a] pb-0.5 sm:pb-0 sm:pr-1"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[7px] font-mono font-bold tracking-wider text-[#ece8df] truncate">
                          7-BAND EQ (±10dB)
                        </span>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              patchXa((prev) => ({
                                ...prev,
                                graphicEqBandsDb: [0, 0, 0, 0, 0, 0, 0],
                              }))
                            }
                            className="px-1 py-0 text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#191815] rounded-[1px] cursor-pointer"
                          >
                            FLAT
                          </button>
                          <button
                            type="button"
                            data-testid="xa5500-geq-toggle"
                            onClick={() =>
                              patchXa((prev) => ({
                                ...prev,
                                graphicEqEnabled: !prev.graphicEqEnabled,
                              }))
                            }
                            className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[1px] cursor-pointer ${
                              xa5500.graphicEqEnabled
                                ? 'bg-[#8cc63f] text-[#111906] border-[#a3e635]'
                                : 'bg-[#22201d] text-[#a39e92] border-[#191815]'
                            }`}
                          >
                            {xa5500.graphicEqEnabled ? 'EQ ON' : 'BYP'}
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-7 gap-[2px] items-end">
                        {GRAPHIC_EQ_FREQS.map((freq, bandIdx) => {
                          const dbVal = xa5500.graphicEqBandsDb[bandIdx] ?? 0;
                          return (
                            <ClarionVerticalBankFader
                              key={freq}
                              label={GRAPHIC_EQ_LABELS[bandIdx]}
                              ariaLabel={`XA Graphic EQ ${GRAPHIC_EQ_LABELS[bandIdx]} Hz`}
                              testId={`xa5500-geq-band-${freq}`}
                              value={dbVal}
                              min={-10}
                              max={10}
                              step={1}
                              defaultValue={0}
                              centerDetent
                              displayText={dbVal > 0 ? `+${dbVal.toFixed(0)}` : dbVal.toFixed(0)}
                              onChange={(v) =>
                                patchXa((prev) => {
                                  const nextBands = [
                                    ...prev.graphicEqBandsDb,
                                  ] as typeof prev.graphicEqBandsDb;
                                  nextBands[bandIdx] = v;
                                  return { ...prev, graphicEqBandsDb: nextBands };
                                })
                              }
                              onTouchChange={(touched) =>
                                onAutomationTouch?.(`master:graphicEqBand:${bandIdx}`, touched)
                              }
                            />
                          );
                        })}
                      </div>
                    </div>

                    {/* 2. Analog Echo Vertical Slider Bank */}
                    <div
                      data-testid="xa5500-echo-section"
                      className="flex flex-col justify-between gap-0.5 border-b sm:border-b-0 sm:border-r border-[#33302a] pb-0.5 sm:pb-0 sm:pr-1"
                    >
                      <div className="flex items-center justify-between gap-0.5">
                        <span className="text-[7px] font-mono font-bold tracking-wider text-[#ece8df]">
                          ECHO
                        </span>
                        <span className="text-[6px] font-mono text-[#d5d0c4]">
                          {xa5500.echo.mode === 'echo-2'
                            ? 'FIX 115ms'
                            : xa5500.echo.mode === 'echo-1'
                            ? 'VAR'
                            : 'OFF'}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-[2px] items-end">
                        <ClarionVerticalBankFader
                          label="DLY"
                          ariaLabel="Delay Analog Echo XA-5500"
                          value={
                            xa5500.echo.mode === 'echo-2'
                              ? CLARION_5500_CONFIG.xa5500.echo2FixedDelayMs.value
                              : xa5500.echo.delayMs
                          }
                          min={35}
                          max={340}
                          step={5}
                          defaultValue={145}
                          disabled={xa5500.echo.mode === 'echo-2'}
                          displayText={`${Math.round(
                            xa5500.echo.mode === 'echo-2'
                              ? CLARION_5500_CONFIG.xa5500.echo2FixedDelayMs.value
                              : xa5500.echo.delayMs
                          )}`}
                          onChange={(v) =>
                            patchXa((prev) => ({
                              ...prev,
                              echo: { ...prev.echo, delayMs: v },
                            }))
                          }
                          onTouchChange={(touched) =>
                            onAutomationTouch?.('master:echoDelayMs', touched)
                          }
                        />
                        <ClarionVerticalBankFader
                          label="RPT"
                          ariaLabel="Repeat Analog Echo XA-5500"
                          value={
                            xa5500.echo.mode === 'echo-2'
                              ? CLARION_5500_CONFIG.xa5500.echo2FixedRepeat.value
                              : xa5500.echo.repeat
                          }
                          min={0}
                          max={0.88}
                          step={0.02}
                          defaultValue={0.42}
                          disabled={xa5500.echo.mode === 'echo-2'}
                          displayText={`${Math.round(
                            (xa5500.echo.mode === 'echo-2'
                              ? CLARION_5500_CONFIG.xa5500.echo2FixedRepeat.value
                              : xa5500.echo.repeat) * 100
                          )}%`}
                          onChange={(v) =>
                            patchXa((prev) => ({
                              ...prev,
                              echo: { ...prev.echo, repeat: v },
                            }))
                          }
                          onTouchChange={(touched) =>
                            onAutomationTouch?.('master:echoRepeat', touched)
                          }
                        />
                        <ClarionVerticalBankFader
                          label="LVL"
                          ariaLabel="Level Analog Echo XA-5500"
                          value={xa5500.echo.level}
                          min={0}
                          max={1}
                          step={0.01}
                          defaultValue={0.45}
                          displayText={(xa5500.echo.level * 10).toFixed(1)}
                          onChange={(v) =>
                            patchXa((prev) => ({
                              ...prev,
                              echo: { ...prev.echo, level: v },
                            }))
                          }
                          onTouchChange={(touched) =>
                            onAutomationTouch?.('master:echoLevel', touched)
                          }
                        />
                      </div>
                    </div>

                    {/* 3. Rhythm Tempo / Level Sliders + Downbeat LED */}
                    <div className="flex flex-col justify-between gap-0.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[7px] font-mono font-bold tracking-wider text-[#ece8df]">
                          RHYTHM
                        </span>
                        <ClarionLiveRhythmDownbeatLed
                          running={xa5500.rhythm.running}
                          initialLit={Boolean(telemetry.clarionTelemetry?.rhythmDownbeatBarLed)}
                          subscribeLiveTelemetry={subscribeLiveTelemetry}
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-[2px] items-end">
                        <ClarionVerticalBankFader
                          label="BPM"
                          ariaLabel="Tempo Rhythm Unit XA-5500"
                          value={xa5500.rhythm.tempoBpm}
                          min={50}
                          max={210}
                          step={1}
                          defaultValue={112}
                          displayText={`${Math.round(xa5500.rhythm.tempoBpm)}`}
                          onChange={(v) =>
                            patchXa((prev) => ({
                              ...prev,
                              rhythm: { ...prev.rhythm, tempoBpm: v },
                            }))
                          }
                        />
                        <ClarionVerticalBankFader
                          label="VOL"
                          ariaLabel="Level Rhythm Unit XA-5500"
                          value={xa5500.rhythm.level}
                          min={0}
                          max={1}
                          step={0.01}
                          defaultValue={0.45}
                          displayText={(xa5500.rhythm.level * 10).toFixed(1)}
                          onChange={(v) =>
                            patchXa((prev) => ({
                              ...prev,
                              rhythm: { ...prev.rhythm, level: v },
                            }))
                          }
                        />
                      </div>
                    </div>
                  </div>

                  {/* 3. PULSADORES LED ÁMBAR / LIMA (ECHO, AMP/MON, 8 PRESETS RITMO Y VOCES, UTILIDADES) */}
                  <div className="clarion-dark-bay rounded-[2px] p-1 flex flex-col gap-1">
                    <div className="grid grid-cols-5 gap-[3px]">
                      {(
                        [
                          { id: 'off' as Xa5500EchoMode, label: 'ECH OFF' },
                          { id: 'echo-1' as Xa5500EchoMode, label: 'ECHO 1' },
                          { id: 'echo-2' as Xa5500EchoMode, label: 'ECHO 2' },
                        ] as const
                      ).map((m) => (
                        <ClarionLedBarKey
                          key={m.id}
                          testId={`xa5500-echo-mode-${m.id}`}
                          label={m.label}
                          active={xa5500.echo.mode === m.id}
                          ledColor={m.id === 'off' ? 'red' : 'amber'}
                          onClick={() =>
                            patchXa((prev) => ({
                              ...prev,
                              echo: { ...prev.echo, mode: m.id },
                            }))
                          }
                        />
                      ))}
                      <ClarionLedBarKey
                        testId="xa5500-speaker-amp-toggle"
                        label="30W AMP"
                        active={xa5500.speakerMonitorEnabled}
                        ledColor="amber"
                        title="Habilitar salida del amplificador estéreo integrado de 30 W (solo monitor)"
                        onClick={() =>
                          patchXa((prev) => ({
                            ...prev,
                            speakerMonitorEnabled: !prev.speakerMonitorEnabled,
                          }))
                        }
                      />
                      <ClarionLedBarKey
                        testId="xa5500-xs5500-toggle"
                        label="XS-5500"
                        active={xa5500.xs5500SpeakersEnabled}
                        ledColor="cyan"
                        title="Simulación acústica XS-5500 (3 vías 8 Ω) únicamente en monitor/altavoces"
                        onClick={() =>
                          patchXa((prev) => ({
                            ...prev,
                            xs5500SpeakersEnabled: !prev.xs5500SpeakersEnabled,
                          }))
                        }
                      />
                    </div>

                    {/* Unidad de Ritmos (8 Presets 1983 + 5 Voces + Start/Stop + Footsw) */}
                    <div data-testid="xa5500-rhythm-section" className="flex flex-col gap-1">
                      <div className="grid grid-cols-4 sm:grid-cols-8 gap-[2px]">
                        {RHYTHM_PRESET_ORDER.map((preset) => (
                          <ClarionLedBarKey
                            key={preset}
                            testId={`xa5500-rhythm-preset-${preset}`}
                            label={XA5500_RHYTHM_PRESET_LABELS[preset]}
                            active={xa5500.rhythm.preset === preset}
                            ledColor="green"
                            onClick={() =>
                              patchXa((prev) => ({
                                ...prev,
                                rhythm: { ...prev.rhythm, preset },
                              }))
                            }
                          />
                        ))}
                      </div>

                      <div className="grid grid-cols-7 gap-[2px]">
                        {(
                          [
                            { key: 'kick' as const, label: 'BD' },
                            { key: 'snare' as const, label: 'SD' },
                            { key: 'hihat' as const, label: 'HH' },
                            { key: 'cymbal' as const, label: 'CYM' },
                            { key: 'percussion' as const, label: 'PERC' },
                          ] as const
                        ).map((voice) => (
                          <ClarionLedBarKey
                            key={voice.key}
                            testId={`xa5500-rhythm-voice-${voice.key}`}
                            label={voice.label}
                            active={xa5500.rhythm.instrumentSwitches[voice.key]}
                            ledColor="amber"
                            onClick={() =>
                              patchXa((prev) => ({
                                ...prev,
                                rhythm: {
                                  ...prev.rhythm,
                                  instrumentSwitches: {
                                    ...prev.rhythm.instrumentSwitches,
                                    [voice.key]: !prev.rhythm.instrumentSwitches[voice.key],
                                  },
                                },
                              }))
                            }
                          />
                        ))}

                        <ClarionLedBarKey
                          testId="xa5500-rhythm-start-stop"
                          label={xa5500.rhythm.running ? 'STOP' : 'START'}
                          active={xa5500.rhythm.running}
                          ledColor="green"
                          onClick={() =>
                            patchXa((prev) => ({
                              ...prev,
                              rhythm: { ...prev.rhythm, running: !prev.rhythm.running },
                            }))
                          }
                        />

                        <button
                          type="button"
                          data-testid="xa5500-rhythm-footswitch"
                          onClick={() =>
                            patchXa((prev) => ({
                              ...prev,
                              rhythm: { ...prev.rhythm, running: !prev.rhythm.running },
                            }))
                          }
                          title="Pedal opcional Start/Stop de ritmos"
                          className="px-0.5 py-0.5 text-[6px] font-mono font-bold bg-[#1f2229] hover:bg-[#2c303a] text-[#d5dce6] border border-[#3a414f] rounded-[2px] cursor-pointer"
                        >
                          FOOTSW
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1 pt-0.5 border-t border-[#23262e]">
                      <button
                        type="button"
                        onClick={onDetectAudioDevices}
                        title={connectedDeviceSummary ?? 'Detectar / conectar interfaz o micrófono'}
                        className={`px-1.5 py-[1px] text-[6.5px] font-mono font-bold border rounded-[2px] cursor-pointer ${
                          micConnected
                            ? 'bg-[#2a3b14] text-[#d9f99d] border-[#84cc16]'
                            : 'bg-[#1d2027] text-[#cbd5e1] border-[#343b48]'
                        }`}
                      >
                        {micConnected ? 'AUDIO IN OK' : 'CONECTAR MIC'}
                      </button>
                      {onOpenFxRoutingForPoint && (
                        <button
                          type="button"
                          onClick={() => onOpenFxRoutingForPoint('ch-1:post-preamp')}
                          className="px-1.5 py-[1px] text-[6.5px] font-mono font-bold bg-[#1d2027] hover:bg-[#2a2f3a] text-[#cbd5e1] border border-[#343b48] rounded-[2px] cursor-pointer"
                        >
                          RACK FX
                        </button>
                      )}
                      {hasCustomXaPreOrEq && onRestoreFactoryPreEq && (
                        <button
                          type="button"
                          data-testid="clarion-restore-factory-pre-eq"
                          onClick={onRestoreFactoryPreEq}
                          className="px-1.5 py-[1px] text-[6.5px] font-mono font-bold bg-[#2b261c] hover:bg-[#3a3324] text-[#fde68a] border border-[#b45309] rounded-[2px] cursor-pointer"
                        >
                          PRE/EQ fábrica
                        </button>
                      )}
                      {hasTestSynthChannel &&
                        (
                          [
                            { label: 'Do4', freq: 261.63 },
                            { label: 'Mi4', freq: 329.63 },
                            { label: 'Sol4', freq: 392.0 },
                          ] as const
                        ).map((n) => (
                          <button
                            key={n.label}
                            type="button"
                            onClick={() => onTriggerSynthNote(n.freq)}
                            className="px-1 py-[1px] text-[6.5px] font-mono font-bold bg-[#162430] hover:bg-[#213647] text-[#7dd3fc] border border-[#2d4a63] rounded-[2px] cursor-pointer"
                          >
                            ♪ {n.label}
                          </button>
                        ))}
                    </div>
                  </div>
                </div>

                {/* ─── COLUMNA DERECHA XA-5500: MASTER / MON + 4 CANALES DE MEZCLA ─── */}
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="flex-1 grid grid-cols-1 lg:grid-cols-[148px_1fr] gap-1 items-stretch">
                    {/* Sección Master con gran dial rotatorio central + medidor estéreo + phones + jacks */}
                    <div
                      data-testid="xa5500-master-section"
                      className="border border-[#322f2a] rounded-[2px] bg-black/15 p-1 flex flex-col items-center justify-between gap-1"
                    >
                      <div className="w-full flex items-center justify-between border-b border-[#3a362f] pb-0.5">
                        <span className="text-[7px] font-mono font-bold tracking-wider text-[#ece8df]">
                          MASTER / MON
                        </span>
                        <span className="text-[6px] font-mono text-[#c5bfb2]">30W OUT</span>
                      </div>

                      <div className="flex items-center justify-around gap-1 w-full">
                        <MasterOutputLedMeter
                          initialMeters={telemetry.masterMeters}
                          initialPreFaderMeters={telemetry.masterPreFaderMeters}
                          subscribeLiveTelemetry={subscribeLiveTelemetry}
                          mode={xa5500.masterMeterMode}
                          onModeChange={(nextMode) =>
                            patchXa((prev) => ({ ...prev, masterMeterMode: nextMode }))
                          }
                          darkPanel
                        />

                        <div className="flex flex-col items-center gap-1">
                          <RotaryKnob
                            label="MASTER"
                            value={xa5500.masterLevel}
                            min={0}
                            max={1}
                            defaultValue={0.8}
                            step={0.01}
                            size="xl"
                            capColor="dark"
                            darkPanel
                            formatValue={(v) => (v * 10).toFixed(1)}
                            onChange={(v) => patchXa((prev) => ({ ...prev, masterLevel: v }))}
                            onTouchChange={(touched) => onAutomationTouch?.('master:fader', touched)}
                          />
                          <RotaryKnob
                            label="PHONES"
                            value={xa5500.phonesLevel}
                            min={0}
                            max={1}
                            defaultValue={0.7}
                            step={0.01}
                            size="xs"
                            capColor="dark"
                            darkPanel
                            formatValue={(v) => (v * 10).toFixed(1)}
                            onChange={(v) => {
                              patchXa((prev) => ({ ...prev, phonesLevel: v }));
                              onSetPhonesLevel(Math.max(xd5500.phonesLevel, v));
                            }}
                            onTouchChange={(touched) =>
                              onAutomationTouch?.('master:phonesLevel', touched)
                            }
                          />
                        </div>
                      </div>

                      <div className="w-full flex items-center justify-around pt-0.5 border-t border-[#3a362f]">
                        <ClarionQuarterInchJack label="PHONES" darkPlate />
                        <ClarionQuarterInchJack label="FOOTSW" darkPlate />
                      </div>
                    </div>

                    {/* 4 Canales de Mezcla XA-5500 con perillas oscuras, faders e inserciones C.A.S.E. */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-[#322f2a] border border-[#322f2a] rounded-[2px] bg-black/10">
                      {xa5500.channels.map((ch, idx) => {
                        const isOverloaded = Boolean(telemetry.channelOverloadLeds[idx]);
                        const resolvedPreamp = resolvePreampModuleConfig(
                          ch.preampModelId ?? 'clarion-5500',
                          CLARION_5500_PREAMP_HARDWARE_CONFIG
                        );
                        const resolvedEq = resolveEqualizerModuleConfig(
                          ch.eqModelId ?? 'clarion-5500',
                          CLARION_5500_EQUALIZER_HARDWARE_CONFIG
                        );
                        const activePreampId = resolvedPreamp.modelId;
                        const activeEqId = resolvedEq.modelId;
                        const trimMaxDb = resolvedPreamp.config.trimRangeDb.value;
                        const eqCfg = resolvedEq.config;
                        const eqGainLimit = eqCfg.gainRangeDb.value;
                        const eqTopo = eqCfg.topology ?? 'two-band-bass-treble';
                        const isSingleTone = eqTopo === 'single-band-high-shelf';
                        const isBaxandall = eqTopo === 'two-band-shelving';
                        const isBassTreble = eqTopo === 'two-band-bass-treble';
                        const isShelfPeak = eqTopo === 'two-band-shelf-peak';

                        const mixerCh = channels[idx];
                        const activeDeviceId = mixerCh?.audioInputDeviceId ?? 'default';
                        const activeInputCh = mixerCh?.audioInputChannel ?? (idx + 1);
                        const selectedDevInfo = audioInputDevices.find((d) => d.deviceId === activeDeviceId);
                        const isExtSource =
                          ch.inputSource === 'mic-line' ||
                          ch.inputSource === 'guitar-hi-z' ||
                          ch.inputSource === 'aux';
                        const physCount = Math.max(
                          2,
                          selectedDevInfo?.channelCount ?? availablePhysicalInputs,
                          activeInputCh
                        );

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

                        const chSendA: ClarionChannelFxSendInfo = channelFxSends?.[idx]?.fxA ?? {
                          gain: 0,
                          insertTap: 'post-fx2',
                        };
                        const chSendB: ClarionChannelFxSendInfo = channelFxSends?.[idx]?.fxB ?? {
                          gain: 0,
                          insertTap: 'post-fx2',
                        };
                        const fxCount = channelFxCounts?.[idx] ?? 0;

                        return (
                          <div
                            key={ch.channelNumber}
                            data-testid={`xa5500-channel-${ch.channelNumber}`}
                            className="p-1 flex flex-col items-center justify-between gap-[3px]"
                          >
                            {/* Cabecera del canal + Selector de fuente en la misma fila */}
                            <div className="w-full flex flex-col gap-[2px] border-b border-[#3a362f] pb-[2px]">
                              <div className="w-full flex items-center gap-[2px]">
                                <span className="text-[8.5px] font-display font-bold text-[#f4f1ea] shrink-0">
                                  CH{ch.channelNumber}
                                </span>
                                <select
                                  aria-label={`Fuente de entrada canal ${ch.channelNumber}`}
                                  data-testid={`xa5500-ch-${ch.channelNumber}-source-select`}
                                  value={ch.inputSource}
                                  onChange={(e) =>
                                    handleXaChannelUpdate(idx, {
                                      inputSource: e.target.value as Xa5500ChannelInputSource,
                                    })
                                  }
                                  className="flex-1 min-w-0 bg-[#191815] text-[#edeae2] border border-[#3e3a33] rounded-[2px] px-0.5 py-0 text-[6.5px] font-mono font-semibold cursor-pointer"
                                >
                                  <option value="xd-tape">XD TAPE</option>
                                  <option value="mic-line">MIC/LINE</option>
                                  <option value="guitar-hi-z">HI-Z</option>
                                  <option value="aux">AUX</option>
                                  <option value="off">OFF</option>
                                </select>
                                {onFocusChannelFx && (
                                  <button
                                    type="button"
                                    onClick={() => onFocusChannelFx(idx)}
                                    title={`Abrir Rack FX para Canal ${ch.channelNumber}`}
                                    className="px-1 py-0 text-[6px] font-mono font-bold bg-[#252420] hover:bg-[#35322c] text-[#eae6dc] border border-[#49443c] rounded-[1px] cursor-pointer shrink-0"
                                  >
                                    {fxCount > 0 ? `FX(${fxCount})` : 'FX'}
                                  </button>
                                )}
                                <span
                                  className={`px-0.5 text-[6.5px] font-mono font-bold rounded-[1px] shrink-0 ${
                                    isOverloaded
                                      ? 'bg-[#dc2626] text-white'
                                      : 'bg-[#1a1917] text-[#848077]'
                                  }`}
                                >
                                  OL
                                </span>
                              </div>

                              {isExtSource && (() => {
                                const defaultAliasDev =
                                  activeDeviceId === 'default'
                                    ? audioInputDevices.find(
                                        (d) =>
                                          !d.isVirtual &&
                                          (d.deviceId === 'default' ||
                                            d.aliasedDeviceIds?.includes('default'))
                                      )
                                    : undefined;
                                const defaultChLimit = Math.max(
                                  1,
                                  defaultAliasDev?.channelCount ?? availablePhysicalInputs ?? 2
                                );
                                const resolvedInputCh =
                                  activeDeviceId === 'default' && activeInputCh > defaultChLimit
                                    ? ((activeInputCh - 1) % defaultChLimit) + 1
                                    : activeInputCh;
                                const selectorModel = buildChannelInputSelectorModel({
                                  audioInputDevices,
                                  audioInputDeviceId: activeDeviceId,
                                  audioInputChannel: resolvedInputCh,
                                  defaultChannelFallback: ch.channelNumber,
                                  availablePhysicalInputs,
                                  includeTestSynth: true,
                                });
                                return (
                                  <div className="w-full flex items-center gap-[2px]">
                                    <select
                                      aria-label={`Entrada de audio canal ${ch.channelNumber}`}
                                      data-testid={`xa5500-ch-${ch.channelNumber}-audio-input-select`}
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
                                        onChannelAudioInputChange(
                                          idx,
                                          parsed.deviceId,
                                          parsed.inputChannel
                                        );
                                      }}
                                      className="flex-1 min-w-0 bg-[#191815] text-[#d6d0c4] border border-[#3a362f] rounded-[2px] px-0.5 py-0 text-[6px] font-mono cursor-pointer truncate"
                                    >
                                      {selectorModel.options.map((opt) => (
                                        <option
                                          key={opt.value}
                                          value={opt.value}
                                          disabled={opt.disabled}
                                        >
                                          {opt.label}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                );
                              })()}
                            </div>

                            {/* Selectores compactos PRE + INS IN + EQ */}
                            <div className="w-full flex flex-col gap-[2px]">
                              <div className="flex items-center gap-[2px] w-full">
                                <span className="text-[5.5px] font-mono font-bold text-[#c5bfb2] w-[14px] shrink-0">
                                  PR
                                </span>
                                <select
                                  aria-label={`Preamplificador canal ${ch.channelNumber}`}
                                  data-testid={`xa5500-ch-${ch.channelNumber}-preamp-select`}
                                  value={activePreampId}
                                  onChange={(e) => {
                                    const nextId = e.target.value as MachineId;
                                    const nextPre = resolvePreampModuleConfig(
                                      nextId,
                                      CLARION_5500_PREAMP_HARDWARE_CONFIG
                                    );
                                    handleXaChannelUpdate(idx, {
                                      preampModelId: nextPre.modelId,
                                      inputTrimDb: Math.max(
                                        0,
                                        Math.min(nextPre.config.trimRangeDb.value, ch.inputTrimDb)
                                      ),
                                    });
                                  }}
                                  className="flex-1 min-w-0 bg-[#191815] text-[#e8e4dc] border border-[#3e3a33] rounded-[2px] px-0.5 py-0 text-[6.5px] font-mono cursor-pointer"
                                >
                                  {preampCatalog.map((mod) => (
                                    <option key={mod.modelId} value={mod.modelId}>
                                      {mod.shortName} ({mod.releaseYear})
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="flex items-center gap-[2px] w-full">
                                <span className="text-[5.5px] font-mono font-bold text-[#c5bfb2] w-[14px] shrink-0">
                                  IN
                                </span>
                                <select
                                  aria-label={`Insert Input canal ${ch.channelNumber}`}
                                  data-testid={`channel-${ch.channelNumber}-insert-select`}
                                  data-bypass={
                                    !inHasProc || primaryInSlot.bypassed ? 'true' : 'false'
                                  }
                                  value={primaryInSlot.processorType}
                                  disabled={!onSelectChannelSlotProcessor}
                                  onChange={(e) =>
                                    onSelectChannelSlotProcessor?.(
                                      idx,
                                      primaryInSlot.id,
                                      e.target.value as UniversalProcessorType
                                    )
                                  }
                                  className={`flex-1 min-w-0 bg-[#191815] border rounded-[2px] px-0.5 py-0 text-[6.5px] font-mono cursor-pointer ${
                                    !inHasProc || primaryInSlot.bypassed
                                      ? 'text-[#969084] border-[#322f2a]'
                                      : 'text-[#f0ede5] border-[#615b51]'
                                  }`}
                                >
                                  <option value="bypass">Ins Bypass</option>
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
                                    className="px-1 py-0 text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#4a443c] rounded-[1px] cursor-pointer shrink-0"
                                  >
                                    Ed.
                                  </button>
                                )}
                                {inHasProc && onToggleChannelInsertBypass && (
                                  <button
                                    type="button"
                                    data-testid={`channel-${ch.channelNumber}-insert-input-bypass`}
                                    onClick={() => onToggleChannelInsertBypass(primaryInSlot.id)}
                                    className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[1px] cursor-pointer shrink-0 ${
                                      primaryInSlot.bypassed
                                        ? 'bg-[#252420] text-[#a39e92] border-[#3d3932]'
                                        : 'bg-[#2a3b14] text-[#d9f99d] border-[#84cc16]'
                                    }`}
                                  >
                                    {primaryInSlot.bypassed ? 'BYP' : 'ON'}
                                  </button>
                                )}
                              </div>

                              <div className="flex items-center gap-[2px] w-full">
                                <span className="text-[5.5px] font-mono font-bold text-[#c5bfb2] w-[14px] shrink-0">
                                  EQ
                                </span>
                                <select
                                  aria-label={`Ecualizador canal ${ch.channelNumber}`}
                                  data-testid={`xa5500-ch-${ch.channelNumber}-eq-select`}
                                  value={activeEqId}
                                  onChange={(e) => {
                                    const nextId = e.target.value as MachineId;
                                    const nextResolved = resolveEqualizerModuleConfig(
                                      nextId,
                                      CLARION_5500_EQUALIZER_HARDWARE_CONFIG
                                    );
                                    const nCfg = nextResolved.config;
                                    const nLimit = nCfg.gainRangeDb.value;
                                    const isFixed =
                                      nCfg.topology === 'two-band-shelving' ||
                                      nCfg.topology === 'two-band-bass-treble' ||
                                      nCfg.topology === 'two-band-shelf-peak' ||
                                      nCfg.topology === 'single-band-high-shelf';
                                    handleXaChannelUpdate(idx, {
                                      eqModelId: nextResolved.modelId,
                                      bassDb: Math.max(-nLimit, Math.min(nLimit, ch.bassDb)),
                                      trebleDb: Math.max(-nLimit, Math.min(nLimit, ch.trebleDb)),
                                      eqLowMidFreqHz: isFixed
                                        ? nCfg.lowShelfCornerHz?.value ?? 100
                                        : Math.max(
                                            nCfg.lowMidMinHz.value,
                                            Math.min(
                                              nCfg.lowMidMaxHz.value,
                                              ch.eqLowMidFreqHz ?? 250
                                            )
                                          ),
                                      eqMidHighFreqHz: isFixed
                                        ? nCfg.highPeakCenterHz?.value ??
                                          nCfg.highShelfCornerHz?.value ??
                                          10000
                                        : Math.max(
                                            nCfg.midHighMinHz.value,
                                            Math.min(
                                              nCfg.midHighMaxHz.value,
                                              ch.eqMidHighFreqHz ?? 3000
                                            )
                                          ),
                                    });
                                  }}
                                  className="flex-1 min-w-0 bg-[#191815] text-[#e8e4dc] border border-[#3e3a33] rounded-[2px] px-0.5 py-0 text-[6.5px] font-mono cursor-pointer"
                                >
                                  {eqCatalog.map((mod) => (
                                    <option key={mod.modelId} value={mod.modelId}>
                                      {mod.shortName} ·{' '}
                                      {mod.topology === 'single-band-high-shelf'
                                        ? 'TONE'
                                        : mod.topology === 'two-band-shelf-peak'
                                        ? '300/4k'
                                        : mod.topology === 'two-band-bass-treble'
                                        ? 'Bass/Treb'
                                        : mod.topology === 'two-band-shelving'
                                        ? 'Baxandall'
                                        : 'Param'}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            {/* TRIM + EQ KNOBS EN PARALELO */}
                            <div className="w-full border-y border-[#3a362f] py-0.5">
                              {isSingleTone ? (
                                <div className="grid grid-cols-2 gap-0.5 place-items-center w-full">
                                  <RotaryKnob
                                    label={`TRIM ${trimMaxDb}`}
                                    value={Math.min(trimMaxDb, ch.inputTrimDb)}
                                    min={0}
                                    max={trimMaxDb}
                                    defaultValue={0}
                                    step={1}
                                    size="xs"
                                    capColor="dark"
                                    darkPanel
                                    disabled={ch.inputSource === 'off'}
                                    formatValue={(v) => `${Math.round(v)}dB`}
                                    onChange={(v) => handleXaChannelUpdate(idx, { inputTrimDb: v })}
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(`ch:${ch.channelNumber}:trimDb`, touched)
                                    }
                                  />
                                  <RotaryKnob
                                    label="TONE 10k"
                                    value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.trebleDb))}
                                    min={-eqGainLimit}
                                    max={eqGainLimit}
                                    defaultValue={0}
                                    step={0.5}
                                    size="xs"
                                    capColor="dark"
                                    centerDetent
                                    darkPanel
                                    formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`}
                                    onChange={(v) => handleXaChannelUpdate(idx, { trebleDb: v })}
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(
                                        `ch:${ch.channelNumber}:eqMidHighGainDb`,
                                        touched
                                      )
                                    }
                                  />
                                </div>
                              ) : isShelfPeak || isBaxandall || isBassTreble ? (
                                <div className="grid grid-cols-3 gap-0.5 place-items-center w-full">
                                  <RotaryKnob
                                    label={`TRIM ${trimMaxDb}`}
                                    value={Math.min(trimMaxDb, ch.inputTrimDb)}
                                    min={0}
                                    max={trimMaxDb}
                                    defaultValue={0}
                                    step={1}
                                    size="xs"
                                    capColor="dark"
                                    darkPanel
                                    disabled={ch.inputSource === 'off'}
                                    formatValue={(v) => `${Math.round(v)}dB`}
                                    onChange={(v) => handleXaChannelUpdate(idx, { inputTrimDb: v })}
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(`ch:${ch.channelNumber}:trimDb`, touched)
                                    }
                                  />
                                  <RotaryKnob
                                    label={isShelfPeak ? 'HI 4k' : 'TREBLE'}
                                    value={Math.max(
                                      -eqGainLimit,
                                      Math.min(eqGainLimit, ch.trebleDb)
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
                                    onChange={(v) => handleXaChannelUpdate(idx, { trebleDb: v })}
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(
                                        `ch:${ch.channelNumber}:eqMidHighGainDb`,
                                        touched
                                      )
                                    }
                                  />
                                  <RotaryKnob
                                    label={isShelfPeak ? 'LO 300' : 'BASS'}
                                    value={Math.max(
                                      -eqGainLimit,
                                      Math.min(eqGainLimit, ch.bassDb)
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
                                    onChange={(v) => handleXaChannelUpdate(idx, { bassDb: v })}
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(
                                        `ch:${ch.channelNumber}:eqLowMidGainDb`,
                                        touched
                                      )
                                    }
                                  />
                                </div>
                              ) : (
                                <div className="flex flex-col gap-0.5 w-full">
                                  <div className="grid grid-cols-3 gap-0.5 place-items-center w-full">
                                    <RotaryKnob
                                      label={`TRIM ${trimMaxDb}`}
                                      value={Math.min(trimMaxDb, ch.inputTrimDb)}
                                      min={0}
                                      max={trimMaxDb}
                                      defaultValue={0}
                                      step={1}
                                      size="xs"
                                      capColor="dark"
                                      darkPanel
                                      disabled={ch.inputSource === 'off'}
                                      formatValue={(v) => `${Math.round(v)}dB`}
                                      onChange={(v) => handleXaChannelUpdate(idx, { inputTrimDb: v })}
                                      onTouchChange={(touched) =>
                                        onAutomationTouch?.(`ch:${ch.channelNumber}:trimDb`, touched)
                                      }
                                    />
                                    <RotaryKnob
                                      label="HI FRQ"
                                      value={Math.max(
                                        eqCfg.midHighMinHz.value,
                                        Math.min(
                                          eqCfg.midHighMaxHz.value,
                                          ch.eqMidHighFreqHz ?? 3000
                                        )
                                      )}
                                      min={eqCfg.midHighMinHz.value}
                                      max={eqCfg.midHighMaxHz.value}
                                      defaultValue={3000}
                                      step={50}
                                      size="xs"
                                      capColor="grey"
                                      darkPanel
                                      formatValue={(v) =>
                                        v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`
                                      }
                                      onChange={(v) =>
                                        handleXaChannelUpdate(idx, { eqMidHighFreqHz: v })
                                      }
                                      onTouchChange={(touched) =>
                                        onAutomationTouch?.(
                                          `ch:${ch.channelNumber}:eqMidHighFreqHz`,
                                          touched
                                        )
                                      }
                                    />
                                    <RotaryKnob
                                      label={`HI±${eqGainLimit}`}
                                      value={Math.max(
                                        -eqGainLimit,
                                        Math.min(eqGainLimit, ch.trebleDb)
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
                                      onChange={(v) => handleXaChannelUpdate(idx, { trebleDb: v })}
                                      onTouchChange={(touched) =>
                                        onAutomationTouch?.(
                                          `ch:${ch.channelNumber}:eqMidHighGainDb`,
                                          touched
                                        )
                                      }
                                    />
                                  </div>
                                  <div className="grid grid-cols-2 gap-0.5 place-items-center w-full">
                                    <RotaryKnob
                                      label="LO FRQ"
                                      value={Math.max(
                                        eqCfg.lowMidMinHz.value,
                                        Math.min(eqCfg.lowMidMaxHz.value, ch.eqLowMidFreqHz ?? 250)
                                      )}
                                      min={eqCfg.lowMidMinHz.value}
                                      max={eqCfg.lowMidMaxHz.value}
                                      defaultValue={250}
                                      step={10}
                                      size="xs"
                                      capColor="grey"
                                      darkPanel
                                      formatValue={(v) =>
                                        v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`
                                      }
                                      onChange={(v) =>
                                        handleXaChannelUpdate(idx, { eqLowMidFreqHz: v })
                                      }
                                      onTouchChange={(touched) =>
                                        onAutomationTouch?.(
                                          `ch:${ch.channelNumber}:eqLowMidFreqHz`,
                                          touched
                                        )
                                      }
                                    />
                                    <RotaryKnob
                                      label={`LO±${eqGainLimit}`}
                                      value={Math.max(
                                        -eqGainLimit,
                                        Math.min(eqGainLimit, ch.bassDb)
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
                                      onChange={(v) => handleXaChannelUpdate(idx, { bassDb: v })}
                                      onTouchChange={(touched) =>
                                        onAutomationTouch?.(
                                          `ch:${ch.channelNumber}:eqLowMidGainDb`,
                                          touched
                                        )
                                      }
                                    />
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* INSERT POST EQ 1 & 2 */}
                            <div className="w-full flex flex-col gap-[2px] border-b border-[#3a362f] pb-0.5">
                              <div className="flex items-center justify-between leading-none">
                                <span className="text-[5.5px] font-mono font-bold text-[#d5d0c4] tracking-wider">
                                  POST EQ 1/2
                                </span>
                                {onSwapChannelPostEqInserts && (
                                  <button
                                    type="button"
                                    data-testid={`channel-${ch.channelNumber}-posteq-swap-btn`}
                                    onClick={() => onSwapChannelPostEqInserts(idx)}
                                    title="Intercambiar orden INSERT POST EQ 1 ↔ 2"
                                    className="px-1 py-0 text-[5.5px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#4a443c] rounded-[1px] cursor-pointer"
                                  >
                                    1⇄2
                                  </button>
                                )}
                              </div>
                              {postEqSlots.map((slot, sIdx) => {
                                const slotNum = sIdx + 1;
                                const hasProc = slot.processorType !== 'bypass';
                                const desc = getProcessorDescriptor(slot.processorType);
                                return (
                                  <div key={slot.id} className="flex items-center gap-[2px] w-full">
                                    <span className="text-[5.5px] font-mono font-bold text-[#c5bfb2] w-2 text-center shrink-0">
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
                                      className={`flex-1 min-w-0 bg-[#191815] border rounded-[2px] px-0.5 py-0 text-[6.5px] font-mono cursor-pointer ${
                                        !hasProc || slot.bypassed
                                          ? 'text-[#969084] border-[#322f2a]'
                                          : 'text-[#f0ede5] border-[#615b51]'
                                      }`}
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
                                        className="px-1 py-0 text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#4a443c] rounded-[1px] cursor-pointer shrink-0"
                                      >
                                        Ed.
                                      </button>
                                    )}
                                    {hasProc && onToggleChannelInsertBypass && (
                                      <button
                                        type="button"
                                        data-testid={`channel-${ch.channelNumber}-posteq-${slotNum}-bypass`}
                                        onClick={() => onToggleChannelInsertBypass(slot.id)}
                                        className={`px-1 py-0 text-[6px] font-mono font-bold border rounded-[1px] cursor-pointer shrink-0 ${
                                          slot.bypassed
                                            ? 'bg-[#252420] text-[#a39e92] border-[#3d3932]'
                                            : 'bg-[#2a3b14] text-[#d9f99d] border-[#84cc16]'
                                        }`}
                                      >
                                        {slot.bypassed ? 'BYP' : 'ON'}
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>

                            {/* ENVÍOS FX A / FX B */}
                            <div className="w-full grid grid-cols-2 gap-0.5 border-b border-[#3a362f] pb-0.5">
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
                                    cap: 'grey' as const,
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
                                  <div
                                    key={item.busId}
                                    className="flex flex-col items-center gap-[1px]"
                                  >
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
                                      className="w-full bg-[#191815] text-[#d6d0c4] border border-[#3a362f] rounded-[2px] px-0.5 py-0 text-[5.5px] font-mono text-center cursor-pointer"
                                    >
                                      <option value="pre-insert">PRE FX</option>
                                      <option value="post-fx1">POST FX1</option>
                                      <option value="post-fx2">POST FX2</option>
                                    </select>
                                  </div>
                                );
                              })}
                            </div>

                            {/* ZONA INFERIOR EN PARALELO: ECHO/MON/PAN/MUTE/SOLO/IN | FADER + METER */}
                            <div className="w-full flex items-stretch justify-between gap-1">
                              {/* Columna izquierda de controles */}
                              <div className="flex-1 min-w-0 flex flex-col justify-between gap-0.5">
                                <ClarionLedBarKey
                                  testId={`xa5500-ch-${ch.channelNumber}-echo-assign`}
                                  label={`ECHO ${ch.effectAssign ? 'ON' : 'OFF'}`}
                                  active={ch.effectAssign}
                                  ledColor="amber"
                                  onClick={() =>
                                    handleXaChannelUpdate(idx, { effectAssign: !ch.effectAssign })
                                  }
                                  className="w-full"
                                />

                                <div className="grid grid-cols-2 gap-0.5 place-items-center">
                                  <RotaryKnob
                                    label="MON"
                                    value={ch.monitorLevel}
                                    min={0}
                                    max={1}
                                    defaultValue={0.7}
                                    step={0.01}
                                    size="xs"
                                    capColor="dark"
                                    darkPanel
                                    formatValue={(v) => (v * 10).toFixed(0)}
                                    onChange={(v) =>
                                      handleXaChannelUpdate(idx, { monitorLevel: v })
                                    }
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(
                                        `ch:${ch.channelNumber}:monitorLevel`,
                                        touched
                                      )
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
                                    onChange={(v) => handleXaChannelUpdate(idx, { pan: v })}
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(`ch:${ch.channelNumber}:pan`, touched)
                                    }
                                  />
                                </div>

                                <div className="flex items-center gap-0.5 pt-0.5 border-t border-[#3a362f]">
                                  <ClarionQuarterInchJack label={`IN ${ch.channelNumber}`} darkPlate />
                                  <div className="flex-1 flex flex-col gap-[2px]">
                                    <ClarionLedBarKey
                                      label="MUTE"
                                      active={ch.mute}
                                      ledColor="red"
                                      onClick={() => handleXaChannelUpdate(idx, { mute: !ch.mute })}
                                    />
                                    <ClarionLedBarKey
                                      label="SOLO"
                                      active={ch.solo}
                                      ledColor="amber"
                                      onClick={() => handleXaChannelUpdate(idx, { solo: !ch.solo })}
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* Columna derecha: Fader */}
                              <div className="flex items-start shrink-0">
                                <div className="w-[46px]">
                                  <LinearFader
                                    label={`CH ${ch.channelNumber}`}
                                    value={ch.fader}
                                    defaultValue={0.75}
                                    compact
                                    onChange={(v) => handleXaChannelUpdate(idx, { fader: v })}
                                    onTouchChange={(touched) =>
                                      onAutomationTouch?.(`ch:${ch.channelNumber}:fader`, touched)
                                    }
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* ═══ EXTENSIONES CREATIVAS C.A.S.E.: MASTER FX A/B ESTÉREO + INSERT MASTER L/R (M1–M3) ═══ */}
              <div
                data-testid="clarion-creative-master-fx-strip"
                className="grid grid-cols-1 lg:grid-cols-[1fr_1fr_1.65fr] gap-1 pt-1 border-t border-[#33302a]"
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
                  const activeSlots = chainBypassed
                    ? []
                    : nonBypassSlots.filter((s) => !s.bypassed);
                  const primarySlot = activeSlots[0] ?? nonBypassSlots[0] ?? slots[0] ?? null;
                  const isBypassed = activeSlots.length === 0;
                  const selectedType = primarySlot?.processorType ?? 'bypass';
                  const desc = getProcessorDescriptor(selectedType);
                  return (
                    <div
                      key={busId}
                      className={`clarion-dark-bay rounded-[2px] px-1.5 py-1 flex flex-col justify-between gap-0.5 ${
                        isBypassed ? 'opacity-85' : ''
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <span className="text-[7.5px] font-display font-bold text-[#f0ede5] tracking-wider shrink-0">
                          {title}
                        </span>
                        <select
                          aria-label={`Efecto estéreo Master ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                          data-testid={`master-${testKey}-select`}
                          data-bypass={isBypassed ? 'true' : 'false'}
                          value={selectedType}
                          disabled={!onChangeMasterFxProcessor}
                          onChange={(e) =>
                            onChangeMasterFxProcessor?.(
                              busId,
                              e.target.value as UniversalProcessorType
                            )
                          }
                          className="flex-1 min-w-0 bg-[#191815] text-[#edeae2] border border-[#3e3a33] rounded-[2px] px-1 py-0 text-[7px] font-mono cursor-pointer"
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
                        {onEditMasterFx &&
                          primarySlot &&
                          primarySlot.processorType !== 'bypass' && (
                            <button
                              type="button"
                              data-testid={`master-${testKey}-edit-btn`}
                              onClick={() => onEditMasterFx(busId)}
                              title={`Editar ${desc.name} (${title})`}
                              className="px-1 py-0 text-[6.5px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#4a443c] rounded-[1px] cursor-pointer shrink-0"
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
                              className={`px-1 py-0 text-[6.5px] font-mono font-bold border rounded-[1px] cursor-pointer shrink-0 ${
                                isBypassed
                                  ? 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
                                  : 'bg-[#2a3b14] text-[#d9f99d] border-[#84cc16]'
                              }`}
                            >
                              {isBypassed ? 'BYP' : 'ON'}
                            </button>
                          )}
                      </div>

                      {ret && onUpdateMasterFxReturn && (
                        <div className="flex items-center gap-1 text-[7px] font-mono">
                          <span className="text-[#b8b2a6] shrink-0">RTN</span>
                          <input
                            type="range"
                            aria-label={`Retorno estéreo Master ${
                              testKey === 'fxa' ? 'FX A' : 'FX B'
                            }`}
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
                            className="flex-1 min-w-0 accent-[#8cc63f] cursor-pointer h-2.5"
                          />
                          <span className="text-[#a3e635] font-bold tabular-nums w-7 text-right shrink-0">
                            {Math.round(ret.volume * 100)}%
                          </span>
                          <button
                            type="button"
                            data-testid={`master-${testKey}-return-mute`}
                            aria-pressed={ret.mute}
                            onClick={() => onUpdateMasterFxReturn(retId, { mute: !ret.mute })}
                            className={`px-1 py-0 text-[6.5px] font-mono font-bold border rounded-[1px] cursor-pointer shrink-0 ${
                              ret.mute
                                ? 'bg-[#991b1b] text-white border-[#ef4444]'
                                : 'bg-[#252420] text-[#d5d0c4] border-[#3d3932]'
                            }`}
                          >
                            M
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* INSERT MASTER L/R (M1 / M2 / M3) */}
                <div className="clarion-dark-bay rounded-[2px] px-1.5 py-1 flex flex-col justify-between gap-0.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[7.5px] font-display font-bold text-[#f0ede5] tracking-wider">
                      INSERT MASTER L/R (ESTÉREO / MASTERING)
                    </span>
                    {onToggleMasterChainBypass && (
                      <button
                        type="button"
                        data-testid="master-chain-bypass-btn"
                        aria-pressed={!masterInsertChainBypassed}
                        onClick={onToggleMasterChainBypass}
                        className={`px-1.5 py-0 text-[6.5px] font-mono font-bold border rounded-[1px] cursor-pointer ${
                          masterInsertChainBypassed
                            ? 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
                            : 'bg-[#2a3b14] text-[#d9f99d] border-[#84cc16]'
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
                      const isBypassed =
                        !hasProc || slot.bypassed || masterInsertChainBypassed;
                      const desc = getProcessorDescriptor(slot.processorType);
                      return (
                        <div
                          key={slot.id}
                          data-testid={`master-slot-${idx}`}
                          className={`bg-[#101215] border border-[#2d2b26] rounded-[2px] px-1 py-0.5 flex items-center gap-0.5 ${
                            isBypassed ? 'opacity-80' : ''
                          }`}
                        >
                          <span className="text-[6.5px] font-mono font-bold text-[#b8b2a6] shrink-0">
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
                            className="flex-1 min-w-0 bg-[#191815] text-[#edeae2] border border-[#3e3a33] rounded-[2px] px-0.5 py-0 text-[6.5px] font-mono cursor-pointer"
                          >
                            <option value="bypass">Bypass</option>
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
                              className="px-0.5 py-0 text-[6px] font-mono font-bold bg-[#292723] hover:bg-[#38342e] text-[#eae6dc] border border-[#4a443c] rounded-[1px] cursor-pointer shrink-0"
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
                              className={`px-0.5 py-0 text-[6px] font-mono font-bold border rounded-[1px] cursor-pointer shrink-0 ${
                                isBypassed
                                  ? 'bg-[#23211d] text-[#a39e92] border-[#3d3932]'
                                  : 'bg-[#2a3b14] text-[#d9f99d] border-[#84cc16]'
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
          </section>

          <ClarionRackHandleSide side="right" />
        </div>
      </div>
    </div>
  );
});
