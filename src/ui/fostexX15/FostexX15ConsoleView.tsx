import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import {
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  type TrackSignalActivityTuple,
} from '../../cassette/TapeActivity';
import type { ReelGeometry } from '../../cassette/TapePosition';
import {
  getMonoInsertCatalog,
  getProcessorDescriptor,
  type UniversalProcessorDescriptor,
  type UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import type { StageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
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
} from '../../machines/HardwareModuleCatalog';
import type { MachineId } from '../../machines/Machine';
import { FOSTEX_X15_HARDWARE_CONFIG } from '../../machines/fostexX15/FostexX15Config';
import { detectFostexX15PingPongFeedback } from '../../machines/fostexX15/FostexX15Routing';
import type {
  FostexX15ChannelState,
  FostexX15MonmixTrackState,
  FostexX15SystemSessionExtension,
  X15InputSelect,
  X15RecAssign,
} from '../../machines/fostexX15/FostexX15Types';
import type { ProcessorRackSlotConfig } from '../../routing/UniversalRoutingTypes';
import type { ChannelMixerState, LoopRangeState, TransportSnapshot } from '../../session/Session';
import type { TrackState } from '../../session/Track';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { MasterOutputLedMeter } from '../meters/MasterOutputLedMeter';
import { ChannelInputSignalDot } from '../meters/ChannelInputSignalDot';
import { TapeTimelinePanel } from '../transport/TapeTimelinePanel';

const X15_LED_SEGMENTS = [
  { id: '+6', label: '+6', threshold: 0.92, color: '#ef3324', dim: 'rgba(239, 51, 36, 0.22)' },
  { id: '+3', label: '+3', threshold: 0.78, color: '#ef3324', dim: 'rgba(239, 51, 36, 0.20)' },
  { id: '0', label: '0', threshold: 0.62, color: '#e84c22', dim: 'rgba(232, 76, 34, 0.22)' },
  { id: '-3', label: '-3', threshold: 0.48, color: '#f1962b', dim: 'rgba(241, 150, 43, 0.20)' },
  { id: '-6', label: '-6', threshold: 0.34, color: '#f1962b', dim: 'rgba(241, 150, 43, 0.18)' },
  { id: '-10', label: '-10', threshold: 0.21, color: '#8ad43e', dim: 'rgba(138, 212, 62, 0.18)' },
  { id: '-14', label: '-14', threshold: 0.10, color: '#6ec44b', dim: 'rgba(110, 196, 75, 0.16)' },
  { id: '-20', label: '-20', threshold: 0.025, color: '#6ec44b', dim: 'rgba(110, 196, 75, 0.15)' },
] as const;

const X15_MONO_CATEGORY_LABELS: ReadonlyArray<{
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

const HUB_TEETH = [0, 60, 120, 180, 240, 300] as const;

export interface FostexX15ConsoleViewProps {
  extension: FostexX15SystemSessionExtension;
  cassette: CassetteState;
  transport: TransportSnapshot;
  reelGeometry: ReelGeometry;
  telemetry: KernelTelemetrySnapshot;
  channels: readonly ChannelMixerState[];
  tracks: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  audioInputDevices: readonly AudioInputDeviceInfo[];
  availablePhysicalInputs: number;
  hasTestSynthChannel: boolean;
  micConnected: boolean;
  connectedDeviceSummary: string | null;
  inputSignalLevels?: readonly number[];
  subscribeChannelInputSignal?: (
    channelIndex: number,
    cb: (level: number) => void
  ) => () => void;
  recordingError: string | null;
  channelFxCounts?: readonly number[];
  hasCustomPreOrEq?: boolean;
  channelInputInsertSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  channelPostEqSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  tapePlaybackSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onUpdateExtension: (
    updater: (prev: FostexX15SystemSessionExtension) => FostexX15SystemSessionExtension
  ) => void;
  onChannelAudioInputChange: (
    channelIndex: number,
    deviceId: string,
    inputChannel: number
  ) => void;
  onDetectAudioDevices: () => void;
  onEnsureAudioDevices?: () => void;
  onTriggerSynthNote: (freq: number) => void;
  onImportTrackFile: (trackIndex: 0 | 1 | 2 | 3, file: File) => void;
  onFocusChannelFx?: (channelIndex: number) => void;
  onRestoreFactoryPreEq?: () => void;
  onSelectChannelSlotProcessor?: (
    channelIndex: number,
    slotId: string,
    processorType: UniversalProcessorType
  ) => void;
  onToggleChannelInsertBypass?: (slotId: string) => void;
  onEditChannelInsertSlot?: (channelIndex: number, slotId: string) => void;
  onSwapChannelPostEqInserts?: (channelIndex: number) => void;
  onSelectTapePlaybackSlotProcessor?: (
    trackIndex: number,
    slotId: string,
    processorType: UniversalProcessorType
  ) => void;
  onEditTapePlaybackSlot?: (trackIndex: number, slotId: string) => void;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRecord: () => void;
  onRecordReady: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onResetCounter: () => void;
  onSetPitch: (pitchFraction: number) => void;
  onSetPhonesLevel: (level: number) => void;
  onSeekMeters: (meters: number) => void;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
  onToggleLoop?: () => void;
  onOpenCassetteDialog: () => void;
  onAutomationTouch?: (target: string, touched: boolean) => void;
}

const WindowsFolderIcon: React.FC<{ gradientId: string }> = ({ gradientId }) => (
  <svg
    viewBox="0 0 24 24"
    className="w-[13px] h-[13px]"
    data-icon="windows-folder"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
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
      fill={`url(#${gradientId})`}
      stroke="#946000"
      strokeWidth="0.65"
    />
    <path d="M2.8 8.4H21.2" stroke="#fff3b0" strokeWidth="0.8" strokeLinecap="round" />
  </svg>
);

function computeX15LedMask(level: number, peak: number): number {
  const effective = Math.max(level, peak);
  let mask = 0;
  for (let i = 0; i < X15_LED_SEGMENTS.length; i++) {
    if (effective >= X15_LED_SEGMENTS[i].threshold) {
      mask |= 1 << i;
    }
  }
  return mask;
}

const FostexX15DualLedMeter: React.FC<{
  isOffA: boolean;
  isOffB: boolean;
  isRemixA: boolean;
  isRemixB: boolean;
  initialLedLevelA: number;
  initialLedLevelB: number;
  initialLedPeakA: number;
  initialLedPeakB: number;
  initialMeterClipA: boolean;
  initialMeterClipB: boolean;
  fallbackLevelA: number;
  fallbackLevelB: number;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  subscribeChannelInputSignal?: (
    channelIndex: number,
    cb: (level: number) => void
  ) => () => void;
}> = React.memo(({
  isOffA,
  isOffB,
  isRemixA,
  isRemixB,
  initialLedLevelA,
  initialLedLevelB,
  initialLedPeakA,
  initialLedPeakB,
  initialMeterClipA,
  initialMeterClipB,
  fallbackLevelA,
  fallbackLevelB,
  subscribeLiveTelemetry,
  subscribeChannelInputSignal,
}) => {
  const [sigA, setSigA] = useState(fallbackLevelA);
  const [sigB, setSigB] = useState(fallbackLevelB);
  const [telMeters, setTelMeters] = useState(() => ({
    levelA: initialLedLevelA,
    levelB: initialLedLevelB,
    peakA: initialLedPeakA,
    peakB: initialLedPeakB,
    clipA: initialMeterClipA,
    clipB: initialMeterClipB,
  }));
  const telMetersRef = useRef(telMeters);
  telMetersRef.current = telMeters;
  const sigRef = useRef({ sigA, sigB });
  sigRef.current = { sigA, sigB };
  const modeRef = useRef({ isOffA, isOffB, isRemixA, isRemixB });
  modeRef.current = { isOffA, isOffB, isRemixA, isRemixB };

  const computeVisualSig = (
    tel: typeof telMeters,
    sA: number,
    sB: number
  ): string => {
    const m = modeRef.current;
    const lA = m.isOffA ? 0 : Math.max(tel.levelA, !m.isRemixA ? sA * 0.5 : 0);
    const lB = m.isOffB ? 0 : Math.max(tel.levelB, !m.isRemixB ? sB * 0.5 : 0);
    const pA = m.isOffA ? 0 : tel.peakA || lA;
    const pB = m.isOffB ? 0 : tel.peakB || lB;
    const cA = !m.isOffA && tel.clipA ? 1 : 0;
    const cB = !m.isOffB && tel.clipB ? 1 : 0;
    return `${computeX15LedMask(lA, pA)}|${computeX15LedMask(lB, pB)}|${cA}|${cB}`;
  };

  useEffect(() => {
    const prev = telMetersRef.current;
    if (
      prev.levelA === initialLedLevelA &&
      prev.levelB === initialLedLevelB &&
      prev.peakA === initialLedPeakA &&
      prev.peakB === initialLedPeakB &&
      prev.clipA === initialMeterClipA &&
      prev.clipB === initialMeterClipB
    ) {
      return;
    }
    const next = {
      levelA: initialLedLevelA,
      levelB: initialLedLevelB,
      peakA: initialLedPeakA,
      peakB: initialLedPeakB,
      clipA: initialMeterClipA,
      clipB: initialMeterClipB,
    };
    telMetersRef.current = next;
    setTelMeters(next);
  }, [
    initialLedLevelA,
    initialLedLevelB,
    initialLedPeakA,
    initialLedPeakB,
    initialMeterClipA,
    initialMeterClipB,
  ]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const xt = live.telemetry.fostexX15Telemetry;
      if (!xt) return;
      const nextLevelA = xt.channelLedLevels[0] ?? 0;
      const nextLevelB = xt.channelLedLevels[1] ?? 0;
      const nextPeakA = xt.channelLedPeaks[0] ?? 0;
      const nextPeakB = xt.channelLedPeaks[1] ?? 0;
      const nextClipA = Boolean(xt.channelMeters[0]?.clip);
      const nextClipB = Boolean(xt.channelMeters[1]?.clip);
      const prev = telMetersRef.current;
      if (
        prev.levelA === nextLevelA &&
        prev.levelB === nextLevelB &&
        prev.peakA === nextPeakA &&
        prev.peakB === nextPeakB &&
        prev.clipA === nextClipA &&
        prev.clipB === nextClipB
      ) {
        return;
      }
      const next = {
        levelA: nextLevelA,
        levelB: nextLevelB,
        peakA: nextPeakA,
        peakB: nextPeakB,
        clipA: nextClipA,
        clipB: nextClipB,
      };
      if (
        computeVisualSig(prev, sigRef.current.sigA, sigRef.current.sigB) ===
        computeVisualSig(next, sigRef.current.sigA, sigRef.current.sigB)
      ) {
        return;
      }
      telMetersRef.current = next;
      setTelMeters(next);
    });
  }, [subscribeLiveTelemetry]);

  useEffect(() => {
    sigRef.current.sigA = fallbackLevelA;
    setSigA(fallbackLevelA);
  }, [fallbackLevelA]);

  useEffect(() => {
    sigRef.current.sigB = fallbackLevelB;
    setSigB(fallbackLevelB);
  }, [fallbackLevelB]);

  useEffect(() => {
    if (!subscribeChannelInputSignal || isOffA || isRemixA) {
      if ((isOffA || isRemixA) && sigRef.current.sigA !== 0) {
        sigRef.current.sigA = 0;
        setSigA(0);
      }
      return;
    }
    return subscribeChannelInputSignal(0, (lvl) => {
      if (sigRef.current.sigA === lvl) return;
      if (
        computeVisualSig(telMetersRef.current, sigRef.current.sigA, sigRef.current.sigB) ===
        computeVisualSig(telMetersRef.current, lvl, sigRef.current.sigB)
      ) {
        return;
      }
      sigRef.current.sigA = lvl;
      setSigA(lvl);
    });
  }, [subscribeChannelInputSignal, isOffA, isRemixA]);

  useEffect(() => {
    if (!subscribeChannelInputSignal || isOffB || isRemixB) {
      if ((isOffB || isRemixB) && sigRef.current.sigB !== 0) {
        sigRef.current.sigB = 0;
        setSigB(0);
      }
      return;
    }
    return subscribeChannelInputSignal(1, (lvl) => {
      if (sigRef.current.sigB === lvl) return;
      if (
        computeVisualSig(telMetersRef.current, sigRef.current.sigA, sigRef.current.sigB) ===
        computeVisualSig(telMetersRef.current, sigRef.current.sigA, lvl)
      ) {
        return;
      }
      sigRef.current.sigB = lvl;
      setSigB(lvl);
    });
  }, [subscribeChannelInputSignal, isOffB, isRemixB]);

  const ledLevelA = isOffA ? 0 : Math.max(telMeters.levelA, !isRemixA ? sigA * 0.5 : 0);
  const ledLevelB = isOffB ? 0 : Math.max(telMeters.levelB, !isRemixB ? sigB * 0.5 : 0);
  const effPeakA = isOffA ? 0 : telMeters.peakA || ledLevelA;
  const effPeakB = isOffB ? 0 : telMeters.peakB || ledLevelB;
  const meterClipA = !isOffA && telMeters.clipA;
  const meterClipB = !isOffB && telMeters.clipB;

  return (
    <div
      data-testid="x15-dual-led-meter"
      style={{
        backgroundColor: '#090a0d',
        borderColor: '#292b34',
        contain: 'layout style paint',
      }}
      className="h-[118px] rounded-[2px] border p-1 flex flex-col justify-between"
      title="Medidor LED dual de picos (-20 a +6 dB) de Canales A y B"
    >
      <div className="flex items-center justify-between text-[7px] font-mono font-bold px-0.5 leading-none">
        <span style={{ color: meterClipA ? 'var(--case-danger)' : '#ede9df' }}>
          A
        </span>
        <span style={{ color: '#9c978d' }}>dB</span>
        <span style={{ color: meterClipB ? 'var(--case-danger)' : '#ede9df' }}>
          B
        </span>
      </div>

      <div className="flex-1 flex flex-col justify-between gap-[1.5px] py-0.5">
        {X15_LED_SEGMENTS.map((seg) => {
          const litA = ledLevelA >= seg.threshold || effPeakA >= seg.threshold;
          const litB = ledLevelB >= seg.threshold || effPeakB >= seg.threshold;
          return (
            <div
              key={seg.id}
              className="grid grid-cols-[9px_1fr_9px] items-center gap-1 flex-1"
            >
              <span
                data-testid={`x15-led-a-${seg.id}`}
                data-lit={litA ? 'true' : 'false'}
                style={{
                  backgroundColor: litA ? seg.color : seg.dim,
                  boxShadow: litA ? `0 0 5px ${seg.color}` : undefined,
                }}
                className="block h-full rounded-[1px]"
              />
              <span
                style={{
                  color:
                    seg.id === '+6' || seg.id === '+3' || seg.id === '0'
                      ? '#ede9df'
                      : '#9c978d',
                }}
                className="text-[6px] font-mono font-bold text-center leading-none tabular-nums"
              >
                {seg.label}
              </span>
              <span
                data-testid={`x15-led-b-${seg.id}`}
                data-lit={litB ? 'true' : 'false'}
                style={{
                  backgroundColor: litB ? seg.color : seg.dim,
                  boxShadow: litB ? `0 0 5px ${seg.color}` : undefined,
                }}
                className="block h-full rounded-[1px]"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
});

function formatX15CounterText(posMeters: number, zeroRefMeters: number): string {
  const nominalSpeedMps = 0.047625;
  const relMeters = posMeters - zeroRefMeters;
  const rawCounts = Math.round((relMeters / nominalSpeedMps) * 2.5);
  const absCounts = Math.abs(rawCounts) % 1000;
  return `${rawCounts < 0 ? '-' : ''}${String(absCounts).padStart(3, '0')}`;
}

const FostexLiveCounterLeaf: React.FC<{
  initialPositionMeters: number;
  initialZeroReferenceMeters: number;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialPositionMeters, initialZeroReferenceMeters, subscribeLiveTelemetry }) => {
  const [counterText, setCounterText] = useState(() =>
    formatX15CounterText(initialPositionMeters, initialZeroReferenceMeters)
  );
  const counterTextRef = useRef(counterText);
  counterTextRef.current = counterText;

  useEffect(() => {
    const next = formatX15CounterText(initialPositionMeters, initialZeroReferenceMeters);
    if (counterTextRef.current === next) return;
    counterTextRef.current = next;
    setCounterText(next);
  }, [initialPositionMeters, initialZeroReferenceMeters]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = formatX15CounterText(
        live.transport.positionMeters,
        live.transport.zeroReferenceMeters
      );
      if (counterTextRef.current === next) return;
      counterTextRef.current = next;
      setCounterText(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <div
      data-testid="x15-tape-counter"
      style={{ backgroundColor: '#07080a', borderColor: '#252730' }}
      className="px-1.5 py-[1px] rounded-[1px] border font-mono text-[12px] font-bold tracking-[0.22em] tabular-nums text-[#f2eee6] leading-none"
    >
      {counterText}
    </div>
  );
});

function mapX15PackR(rMeters: number): number {
  return 17 + Math.max(0, Math.min(1, (rMeters - 0.011) / 0.014)) * 16;
}

const FostexLiveCassetteDoorSvg: React.FC<{
  cassette: CassetteState;
  initialReel: ReelGeometry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ cassette, initialReel, subscribeLiveTelemetry }) => {
  const leftSpoolRef = useRef<SVGGElement>(null);
  const rightSpoolRef = useRef<SVGGElement>(null);
  const supplyPackRef = useRef<SVGCircleElement>(null);
  const takeUpPackRef = useRef<SVGCircleElement>(null);
  const angleLRef = useRef(0);
  const angleRRef = useRef(0);
  const lastPackRRef = useRef({
    s: mapX15PackR(initialReel.supplyRadiusMeters),
    t: mapX15PackR(initialReel.takeUpRadiusMeters),
  });
  const velRef = useRef({
    velL: initialReel.supplyAngularVelocityRadPerSec,
    velR: initialReel.takeUpAngularVelocityRadPerSec,
  });

  const [isSpinning, setIsSpinning] = useState(
    () =>
      Math.abs(initialReel.supplyAngularVelocityRadPerSec) > 1e-4 ||
      Math.abs(initialReel.takeUpAngularVelocityRadPerSec) > 1e-4
  );
  const isSpinningRef = useRef(isSpinning);
  isSpinningRef.current = isSpinning;

  const applyReelGeometryDom = React.useCallback((reel: ReelGeometry) => {
    velRef.current.velL = reel.supplyAngularVelocityRadPerSec;
    velRef.current.velR = reel.takeUpAngularVelocityRadPerSec;
    const nextSpin =
      Math.abs(reel.supplyAngularVelocityRadPerSec) > 1e-4 ||
      Math.abs(reel.takeUpAngularVelocityRadPerSec) > 1e-4;
    if (isSpinningRef.current !== nextSpin) {
      isSpinningRef.current = nextSpin;
      setIsSpinning(nextSpin);
    }

    const nextS = mapX15PackR(reel.supplyRadiusMeters);
    if (Math.abs(nextS - lastPackRRef.current.s) >= 0.05) {
      lastPackRRef.current.s = nextS;
      supplyPackRef.current?.setAttribute('r', nextS.toFixed(2));
    }
    const nextT = mapX15PackR(reel.takeUpRadiusMeters);
    if (Math.abs(nextT - lastPackRRef.current.t) >= 0.05) {
      lastPackRRef.current.t = nextT;
      takeUpPackRef.current?.setAttribute('r', nextT.toFixed(2));
    }
  }, []);

  useEffect(() => {
    applyReelGeometryDom(initialReel);
  }, [initialReel, applyReelGeometryDom]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      applyReelGeometryDom(live.reelGeometry);
    });
  }, [subscribeLiveTelemetry, applyReelGeometryDom]);

  useEffect(() => {
    if (!isSpinning) return;
    let rafId = 0;
    let disposed = false;
    let lastTs = performance.now();
    const radToDeg = 180 / Math.PI;

    const tick = (now: number) => {
      if (disposed || (typeof document !== 'undefined' && document.hidden)) {
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const { velL: vL, velR: vR } = velRef.current;
      angleLRef.current = (angleLRef.current - vL * dt * radToDeg) % 360;
      angleRRef.current = (angleRRef.current - vR * dt * radToDeg) % 360;
      if (leftSpoolRef.current) {
        leftSpoolRef.current.setAttribute(
          'transform',
          `rotate(${angleLRef.current.toFixed(1)} 72 56)`
        );
      }
      if (rightSpoolRef.current) {
        rightSpoolRef.current.setAttribute(
          'transform',
          `rotate(${angleRRef.current.toFixed(1)} 208 56)`
        );
      }
      if (Math.abs(vL) > 1e-4 || Math.abs(vR) > 1e-4) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const scheduleTick = () => {
      if (disposed || rafId !== 0) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        scheduleTick();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    scheduleTick();
    return () => {
      disposed = true;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [isSpinning]);

  return (
    <svg
      viewBox="0 0 280 108"
      style={{ contain: 'layout style paint' }}
      className="w-full h-[84px] block"
      aria-label="Ventana acrílica roja de cassette Fostex X-15"
    >
      <rect
        x="14"
        y="6"
        width="252"
        height="96"
        rx="5"
        fill="rgba(16, 11, 12, 0.88)"
        stroke="rgba(255, 175, 160, 0.22)"
        strokeWidth="1.2"
      />
      <rect
        x="34"
        y="13"
        width="212"
        height="21"
        rx="2"
        fill="rgba(235, 222, 208, 0.88)"
      />
      <text
        x="42"
        y="26"
        fill="#1b1413"
        fontSize="8.5"
        fontFamily="monospace"
        fontWeight="bold"
      >
        {cassette.shellState.label.slice(0, 20)} · {cassette.lengthCode} · CrO₂ 70µs
      </text>

      <rect
        x="34"
        y="37"
        width="212"
        height="44"
        rx="4"
        fill="#0b0808"
        stroke="#3a1c19"
        strokeWidth="1"
      />

      <circle
        ref={supplyPackRef}
        cx="72"
        cy="56"
        r={lastPackRRef.current.s}
        fill="#221514"
        stroke="#412422"
        strokeWidth="1"
      />
      <g ref={leftSpoolRef}>
        <circle cx="72" cy="56" r="13" fill="#d8ccc2" stroke="#181212" strokeWidth="1.5" />
        <circle cx="72" cy="56" r="6.5" fill="#181212" />
        {HUB_TEETH.map((deg) => (
          <rect
            key={deg}
            x="70.8"
            y="44.5"
            width="2.4"
            height="5"
            fill="#181212"
            transform={`rotate(${deg} 72 56)`}
          />
        ))}
      </g>

      <circle
        ref={takeUpPackRef}
        cx="208"
        cy="56"
        r={lastPackRRef.current.t}
        fill="#221514"
        stroke="#412422"
        strokeWidth="1"
      />
      <g ref={rightSpoolRef}>
        <circle cx="208" cy="56" r="13" fill="#d8ccc2" stroke="#181212" strokeWidth="1.5" />
        <circle cx="208" cy="56" r="6.5" fill="#181212" />
        {HUB_TEETH.map((deg) => (
          <rect
            key={deg}
            x="206.8"
            y="44.5"
            width="2.4"
            height="5"
            fill="#181212"
            transform={`rotate(${deg} 208 56)`}
          />
        ))}
      </g>

      <polygon
        points="46,100 234,100 226,86 54,86"
        fill="#171111"
        stroke="rgba(255, 150, 130, 0.24)"
      />
      <text
        x="140"
        y="95.5"
        textAnchor="middle"
        fill="rgba(255, 224, 214, 0.82)"
        fontSize="6.8"
        fontFamily="monospace"
      >
        1⅞ ips · 3180/70 µs · ±0.10% W&amp;F
      </text>
    </svg>
  );
});

export const FostexX15ConsoleView: React.FC<FostexX15ConsoleViewProps> = React.memo(({
  extension,
  cassette,
  transport,
  reelGeometry,
  telemetry,
  channels,
  tracks,
  signalActivity = EMPTY_TRACK_SIGNAL_ACTIVITY,
  loop = { enabled: false, inMeters: null, outMeters: null },
  loopError = null,
  audioInputDevices,
  availablePhysicalInputs,
  micConnected,
  connectedDeviceSummary,
  inputSignalLevels = [0, 0],
  subscribeChannelInputSignal,
  recordingError,
  hasCustomPreOrEq = false,
  channelInputInsertSlotLists = [],
  channelPostEqSlotLists = [],
  tapePlaybackSlotLists = [],
  subscribeLiveTelemetry,
  onUpdateExtension,
  onChannelAudioInputChange,
  onDetectAudioDevices,
  onEnsureAudioDevices,
  onTriggerSynthNote,
  onImportTrackFile,
  onRestoreFactoryPreEq,
  onSelectChannelSlotProcessor,
  onToggleChannelInsertBypass,
  onEditChannelInsertSlot,
  onSwapChannelPostEqInserts,
  onSelectTapePlaybackSlotProcessor,
  onEditTapePlaybackSlot,
  onPlay,
  onStop,
  onPause,
  onRecord,
  onRecordReady,
  onRewind,
  onFastForward,
  onResetCounter,
  onSetPitch,
  onSetPhonesLevel,
  onSeekMeters,
  onSetLoopIn,
  onSetLoopOut,
  onClearLoop,
  onToggleLoop,
  onOpenCassetteDialog,
  onAutomationTouch,
}) => {
  const activeTouchTargetRef = useRef<string | null>(null);
  const onAutomationTouchRef = useRef(onAutomationTouch);
  onAutomationTouchRef.current = onAutomationTouch;
  const trackFileInputRefs = useRef<Array<HTMLInputElement | null>>([null, null, null, null]);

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

  const [liveTransportMeta, setLiveTransportMeta] = useState<{
    state: TransportSnapshot['state'];
    pitchFraction: number;
  }>(() => ({
    state: transport.state,
    pitchFraction: transport.pitchFraction,
  }));
  const liveTransportMetaRef = useRef(liveTransportMeta);
  liveTransportMetaRef.current = liveTransportMeta;
  const [liveFeedback, setLiveFeedback] = useState<{
    loopActive: boolean;
    tracks: [boolean, boolean, boolean, boolean];
  }>(() => {
    const xt = telemetry.fostexX15Telemetry;
    return {
      loopActive: Boolean(xt?.feedbackLoopActive),
      tracks: xt
        ? ([...xt.feedbackTracks] as [boolean, boolean, boolean, boolean])
        : [false, false, false, false],
    };
  });
  const liveFeedbackRef = useRef(liveFeedback);
  liveFeedbackRef.current = liveFeedback;

  useEffect(() => {
    const prev = liveTransportMetaRef.current;
    if (prev.state === transport.state && prev.pitchFraction === transport.pitchFraction) return;
    const next = { state: transport.state, pitchFraction: transport.pitchFraction };
    liveTransportMetaRef.current = next;
    setLiveTransportMeta(next);
  }, [transport.state, transport.pitchFraction]);

  useEffect(() => {
    const xt = telemetry.fostexX15Telemetry;
    if (!xt) return;
    const prev = liveFeedbackRef.current;
    if (
      prev.loopActive === xt.feedbackLoopActive &&
      prev.tracks.every((f, i) => f === xt.feedbackTracks[i])
    ) {
      return;
    }
    const next = {
      loopActive: xt.feedbackLoopActive,
      tracks: [...xt.feedbackTracks] as [boolean, boolean, boolean, boolean],
    };
    liveFeedbackRef.current = next;
    setLiveFeedback(next);
  }, [telemetry.fostexX15Telemetry]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const prevMeta = liveTransportMetaRef.current;
      if (
        prevMeta.state !== live.transport.state ||
        prevMeta.pitchFraction !== live.transport.pitchFraction
      ) {
        const nextMeta = { state: live.transport.state, pitchFraction: live.transport.pitchFraction };
        liveTransportMetaRef.current = nextMeta;
        setLiveTransportMeta(nextMeta);
      }
      const xt = live.telemetry.fostexX15Telemetry;
      if (xt) {
        const prevFb = liveFeedbackRef.current;
        if (
          prevFb.loopActive !== xt.feedbackLoopActive ||
          !prevFb.tracks.every((f, i) => f === xt.feedbackTracks[i])
        ) {
          const nextFb = {
            loopActive: xt.feedbackLoopActive,
            tracks: [...xt.feedbackTracks] as [boolean, boolean, boolean, boolean],
          };
          liveFeedbackRef.current = nextFb;
          setLiveFeedback(nextFb);
        }
      }
    });
  }, [subscribeLiveTelemetry]);

  const preampModules = useMemo(() => listPreampHardwareModules(), []);
  const eqModules = useMemo(() => listEqualizerHardwareModules(), []);
  const monoInsertGroups = useMemo(() => {
    const monoCatalog = getMonoInsertCatalog();
    return X15_MONO_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: monoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
    })).filter((g) => g.items.length > 0);
  }, []);

  const feedbackStatus = useMemo(
    () => detectFostexX15PingPongFeedback(extension),
    [extension]
  );
  const showFeedbackWarning = feedbackStatus.active || liveFeedback.loopActive;

  const chA = extension.channels[0];
  const chB = extension.channels[1];
  const chMixA = channels[0];
  const chMixB = channels[1];

  const activeProfile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];

  const updateChannelExt = (idx: 0 | 1, patch: Partial<FostexX15ChannelState>) => {
    onUpdateExtension((prev) => {
      const nextChannels: [FostexX15ChannelState, FostexX15ChannelState] = [
        { ...prev.channels[0] },
        { ...prev.channels[1] },
      ];
      nextChannels[idx] = { ...nextChannels[idx], ...patch };
      return { ...prev, channels: nextChannels };
    });
  };

  const updateMonmix = (
    trackIdx: 0 | 1 | 2 | 3,
    patch: Partial<FostexX15MonmixTrackState>
  ) => {
    onUpdateExtension((prev) => {
      const nextMonmix = [...prev.monmix] as FostexX15SystemSessionExtension['monmix'];
      nextMonmix[trackIdx] = { ...nextMonmix[trackIdx], ...patch };
      return { ...prev, monmix: nextMonmix };
    });
  };

  const handleZeroFeedbackDestinationMonmix = () => {
    onUpdateExtension((prev) => {
      const nextMonmix = [...prev.monmix] as FostexX15SystemSessionExtension['monmix'];
      for (let t = 0; t < 4; t++) {
        if (feedbackStatus.tracks[t]) {
          nextMonmix[t] = { ...nextMonmix[t], gain: 0 };
        }
      }
      return { ...prev, monmix: nextMonmix };
    });
  };

  const handleTrackFileInput =
    (trackIndex: 0 | 1 | 2 | 3) => (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) onImportTrackFile(trackIndex, file);
    };

  const isRecActive = liveTransportMeta.state === 'RECORD';
  const isRecReady =
    liveTransportMeta.state === 'RECORD_READY' || liveTransportMeta.state === 'RECORD_PAUSE';
  const isPlayActive = liveTransportMeta.state === 'PLAY' || isRecActive;
  const isPauseActive =
    liveTransportMeta.state === 'PAUSE' || liveTransportMeta.state === 'RECORD_PAUSE';
  const isRewActive = liveTransportMeta.state === 'REWIND';
  const isFfActive = liveTransportMeta.state === 'FAST_FORWARD';
  const isStopActive = liveTransportMeta.state === 'STOP';

  const isOffA = chA.inputSelect === 'off';
  const isOffB = chB.inputSelect === 'off';
  const initX15 = telemetry.fostexX15Telemetry;
  const initLedLevelA = initX15?.channelLedLevels[0] ?? 0;
  const initLedLevelB = initX15?.channelLedLevels[1] ?? 0;
  const initLedPeakA = initX15?.channelLedPeaks[0] ?? 0;
  const initLedPeakB = initX15?.channelLedPeaks[1] ?? 0;
  const initMeterClipA = Boolean(initX15?.channelMeters[0]?.clip);
  const initMeterClipB = Boolean(initX15?.channelMeters[1]?.clip);

  const hasCustomOutputEq = extension.monmix.some(
    (m) => m.eqModelId && m.eqModelId !== 'none' && m.eqModelId !== 'cutec-mr402'
  );

  const renderChannelControlsHeader = (idx: 0 | 1) => {
    const xCh = idx === 0 ? chA : chB;
    const mCh = idx === 0 ? chMixA : chMixB;
    const chLetter = idx === 0 ? 'A' : 'B';
    const chNum = idx + 1;
    const isMic = xCh.inputSelect === 'mic';
    const isRemix = xCh.inputSelect === 'remix';
    const isOff = xCh.inputSelect === 'off';
    const preId = xCh.preampModelId ?? 'fostex-x15';
    const eqId = xCh.eqModelId ?? 'fostex-x15';
    const eqMod = resolveEqualizerModuleConfig(eqId, FOSTEX_X15_HARDWARE_CONFIG.equalizer);
    const selectorModel = buildChannelInputSelectorModel({
      audioInputDevices,
      audioInputDeviceId: xCh.audioInputDeviceId,
      audioInputChannel: xCh.audioInputChannel,
      defaultChannelFallback: idx + 1,
      availablePhysicalInputs,
      includeTestSynth: true,
    });
    const hasSignal = !isOff && !isRemix && (inputSignalLevels[idx] ?? 0) > 0.008;

    const inSlots = channelInputInsertSlotLists[idx] ?? [];
    const primaryInSlot: ProcessorRackSlotConfig = inSlots[0] ?? {
      id: `slot-ch${chNum}-access`,
      label: `CH ${chLetter} · Insert Input`,
      processorType: 'bypass',
      bypassed: false,
      params: {},
    };
    const inHasProc = primaryInSlot.processorType !== 'bypass';
    const inDesc = getProcessorDescriptor(primaryInSlot.processorType);

    const rawPostEq = channelPostEqSlotLists[idx] ?? [];
    const postEqSlots: readonly ProcessorRackSlotConfig[] =
      rawPostEq.length >= 2
        ? rawPostEq.slice(0, 2)
        : [
            rawPostEq[0] ?? {
              id: `slot-ch${chNum}-posteq-1`,
              label: `CH ${chLetter} · Insert Post EQ 1`,
              processorType: 'bypass',
              bypassed: false,
              params: {},
            },
            rawPostEq[1] ?? {
              id: `slot-ch${chNum}-posteq-2`,
              label: `CH ${chLetter} · Insert Post EQ 2`,
              processorType: 'bypass',
              bypassed: false,
              params: {},
            },
          ];

    return (
      <div
        data-testid={`x15-channel-${chLetter}-strip`}
        className="rounded-[2px] border border-white/[0.07] bg-[#111216]/80 px-1.5 py-1 flex flex-col gap-[3px]"
      >
        <div className="flex items-center justify-between gap-1 leading-none">
          <div className="flex items-center gap-1">
            <span
              style={{ color: '#e84c22' }}
              className="text-[9.5px] font-display font-extrabold tracking-wider"
            >
              CH {chLetter}
            </span>
            {!isRemix && !isOff && (
              <ChannelInputSignalDot
                channelIndex={idx}
                present={hasSignal}
                subscribeChannelInputSignal={subscribeChannelInputSignal}
                activeTitle={`Señal entrante activa en Canal ${chLetter}`}
                idleTitle={`Sin señal entrante detectada en Canal ${chLetter}`}
                activeBackgroundColor="var(--case-ok)"
                idleBackgroundColor="#252730"
                style={{}}
                className="inline-block w-1.5 h-1.5 rounded-full"
              />
            )}
          </div>
          <span className="text-[6.5px] font-mono text-[#9c978d] uppercase">
            PRE-REC
          </span>
        </div>

        {/* Selector entrada Canal A/B: MIC · LINE · REMIX · OFF (volver a pulsar apaga el canal) */}
        <div
          role="group"
          aria-label={`Selector entrada Canal ${chLetter}`}
          className="case-well grid grid-cols-4 gap-[2px] p-[2px] rounded-[2px]"
        >
          {(['mic', 'line', 'remix', 'off'] as const satisfies readonly X15InputSelect[]).map(
            (mode) => {
              const active = xCh.inputSelect === mode;
              const label =
                mode === 'mic'
                  ? 'MIC'
                  : mode === 'line'
                    ? 'LINE'
                    : mode === 'remix'
                      ? 'REMIX'
                      : 'OFF';
              return (
                <button
                  key={mode}
                  type="button"
                  data-testid={`x15-ch-${chLetter}-input-${mode}`}
                  aria-pressed={active}
                  onClick={() => {
                    const nextMode: X15InputSelect =
                      mode === 'off' ? 'off' : active ? 'off' : mode;
                    updateChannelExt(idx, {
                      inputSelect: nextMode,
                      trimDb:
                        nextMode === 'mic'
                          ? Math.max(20, xCh.trimDb || 30)
                          : nextMode === 'line'
                            ? 0
                            : xCh.trimDb,
                    });
                  }}
                  style={
                    active
                      ? mode === 'off'
                        ? {
                            backgroundColor: '#475569',
                            color: '#f8fafc',
                          }
                        : {
                            backgroundColor: '#e84c22',
                            color: '#170602',
                          }
                      : { color: '#a8a39a' }
                  }
                  className="py-[1px] text-[7px] font-mono font-bold rounded-[1px] cursor-pointer transition-colors leading-tight"
                >
                  {label}
                </button>
              );
            }
          )}
        </div>

        {/* Input Source / MIC Gain */}
        {isOff ? (
          <div
            data-testid={`x15-ch-${chLetter}-off-banner`}
            style={{ color: '#94a3b8', borderColor: 'rgba(148, 163, 184, 0.3)' }}
            className="text-[7px] font-mono px-1 py-[2px] rounded-[2px] border border-dashed leading-tight text-center"
          >
            CANAL {chLetter} OFF (SILENCIADO)
          </div>
        ) : isRemix ? (
          <div
            style={{ color: '#f1962b', borderColor: 'rgba(241, 150, 43, 0.25)' }}
            className="text-[7px] font-mono px-1 py-[2px] rounded-[2px] border border-dashed leading-tight text-center"
          >
            BUS REMIX {chLetter} (MONMIX 1–4)
          </div>
        ) : (
          <div className="flex flex-col gap-[2px]">
            <div className="flex items-center gap-1">
              <select
                aria-label={`Fuente física Canal ${chLetter}`}
                value={selectorModel.selectedValue}
                onPointerDown={onEnsureAudioDevices}
                onMouseDown={onEnsureAudioDevices}
                onFocus={onEnsureAudioDevices}
                onChange={(e) => {
                  const parsed = parseChannelInputSelectorValue(e.target.value);
                  if (!parsed) return;
                  onChannelAudioInputChange(idx, parsed.deviceId, parsed.inputChannel);
                }}
                className="case-select flex-1 min-w-0 px-1 py-0 text-[7px] font-mono truncate cursor-pointer"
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
                  onClick={() => onTriggerSynthNote(idx === 0 ? 220 : 330)}
                  className="case-drawn-btn-accent px-1 py-0 text-[7px] font-mono font-bold cursor-pointer shrink-0 leading-tight"
                  title="Disparar nota de prueba al preamplificador"
                >
                  Nota
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onDetectAudioDevices}
                  className="case-drawn-btn px-1 py-0 text-[7px] font-mono cursor-pointer shrink-0 leading-tight"
                  title="Conectar o detectar interfaz de audio / micrófono"
                >
                  Placa
                </button>
              )}
            </div>

            {isMic && (
              <div className="flex items-center gap-1.5">
                <span className="text-[6.5px] font-mono text-[#e84c22] font-bold whitespace-nowrap">
                  MIC +{xCh.trimDb.toFixed(0)}dB
                </span>
                <input
                  type="range"
                  aria-label={`Ganancia MIC Canal ${chLetter}`}
                  min={0}
                  max={40}
                  step={1}
                  value={xCh.trimDb}
                  onPointerDown={() => beginTouch(`ch:${idx + 1}:trimDb`)}
                  onPointerUp={endTouch}
                  onPointerCancel={endTouch}
                  onChange={(e) => updateChannelExt(idx, { trimDb: Number(e.target.value) })}
                  className="case-range flex-1 h-1 cursor-pointer"
                />
              </div>
            )}
          </div>
        )}

        {/* Interchangeable PRE / EQ C.A.S.E. Modules (pre-grabación) */}
        <div className="grid grid-cols-2 gap-1 pt-[2px] border-t border-white/[0.06]">
          <label className="flex items-center gap-0.5 min-w-0">
            <span className="text-[6px] font-mono text-[#9c978d] shrink-0">PRE</span>
            <select
              aria-label={`Módulo PRE Canal ${chLetter}`}
              value={preId}
              onChange={(e) =>
                updateChannelExt(idx, { preampModelId: e.target.value as MachineId })
              }
              className="case-select flex-1 min-w-0 px-0.5 py-0 text-[6.5px] font-mono truncate cursor-pointer"
            >
              {preampModules.map((mod) => (
                <option key={mod.modelId} value={mod.modelId}>
                  {mod.shortName}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-0.5 min-w-0">
            <span
              title={`EQ pre-grabación (${eqMod.shortName})`}
              className="text-[6px] font-mono text-[#9c978d] shrink-0"
            >
              EQ
            </span>
            <select
              aria-label={`Módulo EQ Canal ${chLetter}`}
              data-testid={`x15-ch-${chLetter}-eq-select`}
              value={eqId}
              onChange={(e) => {
                const nextEqId = e.target.value as MachineId;
                const nextMod = resolveEqualizerModuleConfig(
                  nextEqId,
                  FOSTEX_X15_HARDWARE_CONFIG.equalizer
                );
                const nCfg = nextMod.config;
                const nLim = nCfg.gainRangeDb.value;
                const isFixed =
                  nCfg.topology === 'two-band-shelving' ||
                  nCfg.topology === 'two-band-bass-treble' ||
                  nCfg.topology === 'two-band-shelf-peak' ||
                  nCfg.topology === 'single-band-high-shelf';
                updateChannelExt(idx, {
                  eqModelId: nextEqId,
                  bassDb: Math.max(-nLim, Math.min(nLim, xCh.bassDb)),
                  trebleDb: Math.max(-nLim, Math.min(nLim, xCh.trebleDb)),
                  eqLowMidFreqHz: isFixed
                    ? nCfg.lowShelfCornerHz?.value ?? 100
                    : Math.max(
                        nCfg.lowMidMinHz.value,
                        Math.min(
                          nCfg.lowMidMaxHz.value,
                          xCh.eqLowMidFreqHz ?? mCh?.eqLowMidFreqHz ?? 250
                        )
                      ),
                  eqMidHighFreqHz: isFixed
                    ? nCfg.highPeakCenterHz?.value ?? nCfg.highShelfCornerHz?.value ?? 10000
                    : Math.max(
                        nCfg.midHighMinHz.value,
                        Math.min(
                          nCfg.midHighMaxHz.value,
                          xCh.eqMidHighFreqHz ?? mCh?.eqMidHighFreqHz ?? 3000
                        )
                      ),
                });
              }}
              className="case-select flex-1 min-w-0 px-0.5 py-0 text-[6.5px] font-mono truncate cursor-pointer"
            >
              {eqModules.map((mod) => (
                <option key={mod.modelId} value={mod.modelId}>
                  {mod.shortName}
                </option>
              ))}
              <option value="cutec-mr402">Sin EQ (Bypass)</option>
            </select>
          </label>
        </div>

        {/* Compact Mono Insert Slots on Input Channel (INS IN & POST EQ 1/2 — sin envíos) */}
        <div className="pt-[2px] border-t border-white/[0.06] flex flex-col gap-[2px]">
          <div className="flex items-center gap-[2px] w-full">
            <span
              title="Insert Input mono (post-PRE / pre-EQ)"
              className="text-[6px] font-mono font-bold text-[#9c978d] shrink-0"
            >
              IN
            </span>
            <select
              aria-label={`Insert Input Canal ${chLetter}`}
              data-testid={`x15-ch-${chLetter}-insert-in-select`}
              value={primaryInSlot.processorType}
              disabled={!onSelectChannelSlotProcessor}
              onChange={(e) =>
                onSelectChannelSlotProcessor?.(
                  idx,
                  primaryInSlot.id,
                  e.target.value as UniversalProcessorType
                )
              }
              className={`case-select ${
                !inHasProc || primaryInSlot.bypassed ? 'case-select-bypass' : ''
              } flex-1 min-w-0 h-[14px] px-0.5 py-0 text-[6px] font-mono cursor-pointer leading-tight`}
            >
              <option value="bypass">Insert IN: Bypass</option>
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
                onClick={() => onEditChannelInsertSlot(idx, primaryInSlot.id)}
                title={`Editar ${inDesc.name}`}
                className="case-drawn-btn px-[3px] py-0 text-[5.5px] font-mono font-bold cursor-pointer shrink-0"
              >
                Ed.
              </button>
            )}
            {inHasProc && onToggleChannelInsertBypass && (
              <button
                type="button"
                onClick={() => onToggleChannelInsertBypass(primaryInSlot.id)}
                style={
                  !primaryInSlot.bypassed
                    ? {
                        backgroundColor: 'var(--case-ok)',
                        color: 'var(--case-ok-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : undefined
                }
                className={`${
                  primaryInSlot.bypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                } px-[3px] py-0 text-[5.5px] font-mono font-bold cursor-pointer shrink-0`}
              >
                {primaryInSlot.bypassed ? 'BYP' : 'ON'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-[1fr_auto] items-center gap-[2px]">
            <div className="flex flex-col gap-[1px] min-w-0">
              {postEqSlots.map((slot, sIdx) => {
                const hasProc = slot.processorType !== 'bypass';
                const desc = getProcessorDescriptor(slot.processorType);
                return (
                  <div key={slot.id} className="flex items-center gap-[2px] w-full">
                    <span className="text-[5.5px] font-mono font-bold text-[#9c978d] shrink-0">
                      P{sIdx + 1}
                    </span>
                    <select
                      aria-label={`Insert Post EQ ${sIdx + 1} Canal ${chLetter}`}
                      data-testid={`x15-ch-${chLetter}-posteq-${sIdx + 1}-select`}
                      value={slot.processorType}
                      disabled={!onSelectChannelSlotProcessor}
                      onChange={(e) =>
                        onSelectChannelSlotProcessor?.(
                          idx,
                          slot.id,
                          e.target.value as UniversalProcessorType
                        )
                      }
                      className={`case-select ${
                        !hasProc || slot.bypassed ? 'case-select-bypass' : ''
                      } flex-1 min-w-0 h-[13px] px-0.5 py-0 text-[6px] font-mono cursor-pointer leading-tight`}
                    >
                      <option value="bypass">Post EQ {sIdx + 1}: Bypass</option>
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
                        onClick={() => onEditChannelInsertSlot(idx, slot.id)}
                        title={`Editar ${desc.name}`}
                        className="case-drawn-btn px-[2px] py-0 text-[5.5px] font-mono font-bold cursor-pointer shrink-0"
                      >
                        Ed
                      </button>
                    )}
                    {hasProc && onToggleChannelInsertBypass && (
                      <button
                        type="button"
                        onClick={() => onToggleChannelInsertBypass(slot.id)}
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
                        } px-[2px] py-0 text-[5.5px] font-mono font-bold cursor-pointer shrink-0`}
                      >
                        {slot.bypassed ? 'B' : 'O'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {onSwapChannelPostEqInserts && (
              <button
                type="button"
                onClick={() => onSwapChannelPostEqInserts(idx)}
                title={`Intercambiar orden Post EQ 1 ↔ 2 Canal ${chLetter}`}
                className="case-drawn-btn px-[3px] py-0.5 text-[5.5px] font-mono font-bold cursor-pointer shrink-0 leading-none"
              >
                1⇄2
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderChannelPreRecEqKnobs = (idx: 0 | 1) => {
    const xCh = idx === 0 ? chA : chB;
    const chLetter = idx === 0 ? 'A' : 'B';
    const eqId = xCh.eqModelId ?? 'fostex-x15';
    const eqMod = resolveEqualizerModuleConfig(eqId, FOSTEX_X15_HARDWARE_CONFIG.equalizer);
    const eqCfg = eqMod.config;
    const eqLimit = eqCfg.gainRangeDb.value || 12;
    const isNone = eqCfg.topology === 'none';
    const isSingleTone = eqCfg.topology === 'single-band-high-shelf';
    const isShelfPeak = eqCfg.topology === 'two-band-shelf-peak';
    const isBaxandall = eqCfg.topology === 'two-band-shelving';
    const isBassTreble = eqCfg.topology === 'two-band-bass-treble';

    if (isNone) {
      return (
        <div
          data-testid={`x15-ch-${chLetter}-eq-bypass`}
          className="flex-1 flex items-center justify-center rounded-[2px] border border-dashed border-white/15 bg-black/25 px-1 py-2 text-[7px] font-mono text-[#9c978d] text-center"
        >
          Sin EQ (Bypass)
        </div>
      );
    }

    if (isSingleTone) {
      return (
        <div className="flex-1 flex items-center justify-center">
          <RotaryKnob
            label="TONE 10k"
            value={Math.max(-eqLimit, Math.min(eqLimit, xCh.trebleDb))}
            min={-eqLimit}
            max={eqLimit}
            defaultValue={0}
            step={0.5}
            capColor="amber"
            size="sm"
            centerDetent
            darkPanel
            formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
            onChange={(val) =>
              updateChannelExt(idx, {
                trebleDb: val,
                eqMidHighFreqHz: eqCfg.highShelfCornerHz?.value ?? 10000,
              })
            }
            onTouchChange={(touched) =>
              onAutomationTouch?.(`ch:${idx + 1}:eqMidHighGainDb`, touched)
            }
          />
        </div>
      );
    }

    if (isShelfPeak || isBaxandall || isBassTreble) {
      const hiLabel = isShelfPeak ? 'HIGH 4k' : 'TREBLE';
      const loLabel = isShelfPeak ? 'LOW 300' : 'BASS';
      const hiHz = eqCfg.highPeakCenterHz?.value ?? eqCfg.highShelfCornerHz?.value ?? 10000;
      const loHz = eqCfg.lowShelfCornerHz?.value ?? 100;
      const isNativeX15Eq = eqId === 'fostex-x15';
      return (
        <div className="flex-1 flex flex-col items-center justify-around gap-0.5">
          <RotaryKnob
            label={hiLabel}
            value={Math.max(-eqLimit, Math.min(eqLimit, xCh.trebleDb))}
            min={-eqLimit}
            max={eqLimit}
            defaultValue={0}
            step={0.5}
            capColor={isNativeX15Eq ? 'dark' : 'amber'}
            pointerColor={isNativeX15Eq ? '#f5c71a' : undefined}
            tickColor="#e4e0d6"
            size="sm"
            centerDetent
            darkPanel
            formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
            onChange={(val) =>
              updateChannelExt(idx, { trebleDb: val, eqMidHighFreqHz: hiHz })
            }
            onTouchChange={(touched) =>
              onAutomationTouch?.(`ch:${idx + 1}:eqMidHighGainDb`, touched)
            }
          />
          <RotaryKnob
            label={loLabel}
            value={Math.max(-eqLimit, Math.min(eqLimit, xCh.bassDb))}
            min={-eqLimit}
            max={eqLimit}
            defaultValue={0}
            step={0.5}
            capColor={isNativeX15Eq ? 'dark' : 'grey'}
            pointerColor={isNativeX15Eq ? '#f5c71a' : undefined}
            tickColor="#e4e0d6"
            size="sm"
            centerDetent
            darkPanel
            formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
            onChange={(val) =>
              updateChannelExt(idx, { bassDb: val, eqLowMidFreqHz: loHz })
            }
            onTouchChange={(touched) =>
              onAutomationTouch?.(`ch:${idx + 1}:eqLowMidGainDb`, touched)
            }
          />
        </div>
      );
    }

    // Parametric EQ (Tascam 244 / Tascam 246)
    const hiFreqVal = Math.max(
      eqCfg.midHighMinHz.value,
      Math.min(eqCfg.midHighMaxHz.value, xCh.eqMidHighFreqHz ?? 3000)
    );
    const loFreqVal = Math.max(
      eqCfg.lowMidMinHz.value,
      Math.min(eqCfg.lowMidMaxHz.value, xCh.eqLowMidFreqHz ?? 250)
    );
    return (
      <div
        data-testid={`x15-ch-${chLetter}-parametric-eq`}
        className="flex-1 grid grid-cols-2 gap-x-0.5 gap-y-0.5 place-items-center w-full"
      >
        <RotaryKnob
          label="HI Hz"
          value={hiFreqVal}
          min={eqCfg.midHighMinHz.value}
          max={eqCfg.midHighMaxHz.value}
          defaultValue={Math.round((eqCfg.midHighMinHz.value + eqCfg.midHighMaxHz.value) / 2)}
          step={50}
          capColor="blue"
          size="xs"
          darkPanel
          formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}`)}
          onChange={(v) => updateChannelExt(idx, { eqMidHighFreqHz: v })}
          onTouchChange={(touched) =>
            onAutomationTouch?.(`ch:${idx + 1}:eqMidHighFreqHz`, touched)
          }
        />
        <RotaryKnob
          label={`HI ±${eqLimit}`}
          value={Math.max(-eqLimit, Math.min(eqLimit, xCh.trebleDb))}
          min={-eqLimit}
          max={eqLimit}
          defaultValue={0}
          step={0.5}
          capColor="amber"
          size="xs"
          centerDetent
          darkPanel
          formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
          onChange={(v) => updateChannelExt(idx, { trebleDb: v })}
          onTouchChange={(touched) =>
            onAutomationTouch?.(`ch:${idx + 1}:eqMidHighGainDb`, touched)
          }
        />
        <RotaryKnob
          label="LO Hz"
          value={loFreqVal}
          min={eqCfg.lowMidMinHz.value}
          max={eqCfg.lowMidMaxHz.value}
          defaultValue={Math.round((eqCfg.lowMidMinHz.value + eqCfg.lowMidMaxHz.value) / 2)}
          step={10}
          capColor="blue"
          size="xs"
          darkPanel
          formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`)}
          onChange={(v) => updateChannelExt(idx, { eqLowMidFreqHz: v })}
          onTouchChange={(touched) =>
            onAutomationTouch?.(`ch:${idx + 1}:eqLowMidFreqHz`, touched)
          }
        />
        <RotaryKnob
          label={`LO ±${eqLimit}`}
          value={Math.max(-eqLimit, Math.min(eqLimit, xCh.bassDb))}
          min={-eqLimit}
          max={eqLimit}
          defaultValue={0}
          step={0.5}
          capColor="amber"
          size="xs"
          centerDetent
          darkPanel
          formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
          onChange={(v) => updateChannelExt(idx, { bassDb: v })}
          onTouchChange={(touched) =>
            onAutomationTouch?.(`ch:${idx + 1}:eqLowMidGainDb`, touched)
          }
        />
      </div>
    );
  };

  return (
    <div
      data-testid="fostex-x15-console-view"
      className="flex-1 flex flex-col min-w-0 machine-faceplate text-[var(--case-face-ink)]"
    >
      {/* Top Matte Charcoal Faceplate Bar */}
      <div
        style={{
          backgroundColor: 'var(--case-faceplate-header)',
          borderBottomColor: '#e84c22',
        }}
        className="px-2.5 py-[2px] border-b-[1.5px] flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            style={{ color: '#e84c22' }}
            className="font-display font-extrabold tracking-[0.14em] text-[12px] leading-none whitespace-nowrap"
          >
            FOSTEX X-15
          </span>
          <span style={{ color: '#b0aba0' }} className="text-[8px] font-mono truncate">
            MULTITRACKER 1983 · MIXER 4×2 · 1⅞ ips (4,75 cm/s) · 2 CABEZALES
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(hasCustomPreOrEq || hasCustomOutputEq) && (
            <button
              type="button"
              onClick={() => {
                onRestoreFactoryPreEq?.();
                onUpdateExtension((prev) => ({
                  ...prev,
                  channels: [
                    {
                      ...prev.channels[0],
                      preampModelId: 'fostex-x15',
                      eqModelId: 'fostex-x15',
                      eqLowMidFreqHz: 100,
                      eqMidHighFreqHz: 10000,
                    },
                    {
                      ...prev.channels[1],
                      preampModelId: 'fostex-x15',
                      eqModelId: 'fostex-x15',
                      eqLowMidFreqHz: 100,
                      eqMidHighFreqHz: 10000,
                    },
                  ],
                  monmix: prev.monmix.map((m) => ({
                    trackNumber: m.trackNumber,
                    gain: m.gain,
                    pan: m.pan,
                    eqModelId: 'none',
                  })) as FostexX15SystemSessionExtension['monmix'],
                }));
              }}
              className="case-drawn-btn px-1.5 py-0 text-[7.5px] font-mono font-bold cursor-pointer leading-tight"
            >
              PRE/EQ fábrica
            </button>
          )}
          <span
            style={{ color: connectedDeviceSummary ? 'var(--case-ok)' : '#b0aba0' }}
            className="text-[7.5px] font-mono whitespace-nowrap"
          >
            {connectedDeviceSummary ? `Placa: ${connectedDeviceSummary}` : 'CrO₂ 70 µs'}
          </span>
          <button
            type="button"
            data-testid="x15-dolby-b-toggle"
            aria-pressed={extension.dolbyBEnabled}
            onClick={() =>
              onUpdateExtension((prev) => ({
                ...prev,
                dolbyBEnabled: !prev.dolbyBEnabled,
              }))
            }
            style={
              extension.dolbyBEnabled
                ? {
                    backgroundColor: '#e84c22',
                    color: '#170602',
                    borderColor: '#4a170a',
                  }
                : undefined
            }
            className={`${
              extension.dolbyBEnabled ? 'border rounded-[2px]' : 'case-drawn-btn'
            } px-1.5 py-0 text-[7.5px] font-mono font-bold cursor-pointer whitespace-nowrap leading-tight`}
            title="Activar o desactivar reducción de ruido Dolby B (Sanyo LA2730)"
          >
            DOLBY B (LA2730): {extension.dolbyBEnabled ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      {/* Real Ping-Pong Feedback Loop Hazard Banner */}
      {showFeedbackWarning && (
        <div
          role="alert"
          data-testid="x15-feedback-warning"
          style={{
            backgroundColor: 'rgba(226, 56, 40, 0.16)',
            borderColor: 'var(--case-danger)',
            color: '#ffd7d2',
          }}
          className="mx-2 mt-1 px-2.5 py-0.5 rounded-[3px] border flex flex-wrap items-center justify-between gap-2 text-[9px] font-mono"
        >
          <span>
            <strong style={{ color: '#ff6c5c' }}>REALIMENTACIÓN PING-PONG DETECTADA:</strong>{' '}
            Pista(s) destino [{feedbackStatus.warningTracks.join(', ')}] con{' '}
            <strong>MONMIX GAIN abierto</strong> mientras el canal graba desde{' '}
            <strong>REMIX</strong> (comportamiento real del manual X-15). Bajá el GAIN MONMIX a 0.
          </span>
          <button
            type="button"
            data-testid="x15-zero-feedback-monmix-btn"
            onClick={handleZeroFeedbackDestinationMonmix}
            style={{
              backgroundColor: 'var(--case-danger)',
              color: 'var(--case-danger-ink)',
            }}
            className="px-2 py-0.5 rounded-[2px] text-[8px] font-bold cursor-pointer shrink-0"
          >
            Poner MONMIX destino en 0
          </button>
        </div>
      )}

      {/* Main Single-Screen Two-Half Hardware Chassis */}
      <div className="p-1 grid grid-cols-1 lg:grid-cols-[1.30fr_0.90fr] gap-1.5 flex-1">
        {/* LEFT HALF: 4x2 MONMIX Output Tracks (with Output EQ & Insert Slots + Folder Import) + 2 Pre-Rec Input Channels */}
        <div className="x15-silkscreen-panel rounded-[3px] p-1 flex flex-col justify-between gap-1">
          {/* TOP ROW: MONMIX 4 Vertical Output Columns (1, 2, 3, 4) */}
          <div className="border-b border-[#e84c22]/40 pb-1">
            <div className="grid grid-cols-[44px_repeat(4,1fr)] items-stretch gap-1">
              {/* Left Margin Crisp White Hardware Silkscreen Labels */}
              <div className="flex flex-col justify-between py-0.5 pr-1 border-r border-white/[0.08] text-left leading-none">
                <span className="text-[7.5px] font-display font-extrabold tracking-wider text-[#ede9df]">
                  MONMIX
                </span>
                <span className="text-[6.5px] font-mono font-bold text-[#ede9df]">
                  GAIN/PAN
                </span>
                <span className="text-[6.5px] font-mono font-bold text-[#9bc5ff]">
                  EQ SAL.
                </span>
                <span className="text-[6px] font-mono text-[#9c978d]">
                  INS SAL.
                </span>
              </div>

              {extension.monmix.map((mon, tIdx) => {
                const trackNum = (tIdx + 1) as 1 | 2 | 3 | 4;
                const trState = tracks[tIdx];
                const hasAudio = Boolean(trState && trState.recordings.length > 0);
                const isRecArmed = chA.recAssign === trackNum || chB.recAssign === trackNum;
                const isActivelyRec = isRecActive && isRecArmed;
                const isFeedback =
                  feedbackStatus.tracks[tIdx] || liveFeedback.tracks[tIdx];

                const outEqId = mon.eqModelId ?? 'none';
                const hasOutputEq = outEqId !== 'none' && outEqId !== 'cutec-mr402';
                const outEqCfg = hasOutputEq
                  ? resolveEqualizerModuleConfig(outEqId as MachineId).config
                  : null;
                const outEqLim = outEqCfg?.gainRangeDb.value ?? 12;
                const outIsSingle = outEqCfg?.topology === 'single-band-high-shelf';
                const outIsShelfPeak = outEqCfg?.topology === 'two-band-shelf-peak';
                const outIsTwoBandFixed =
                  outIsShelfPeak ||
                  outEqCfg?.topology === 'two-band-shelving' ||
                  outEqCfg?.topology === 'two-band-bass-treble';

                const tapeSlots = tapePlaybackSlotLists[tIdx] ?? [];
                const primaryTapeSlot: ProcessorRackSlotConfig = tapeSlots[0] ?? {
                  id: `slot-tape${trackNum}-playback`,
                  label: `Pista ${trackNum} · Insert Salida`,
                  processorType: 'bypass',
                  bypassed: false,
                  params: {},
                };
                const tapeHasProc = primaryTapeSlot.processorType !== 'bypass';
                const tapeProcDesc = getProcessorDescriptor(primaryTapeSlot.processorType);

                return (
                  <div
                    key={trackNum}
                    data-testid={`x15-monmix-track-${trackNum}`}
                    style={{
                      backgroundColor: isFeedback ? 'rgba(226, 56, 40, 0.12)' : 'rgba(14, 15, 19, 0.45)',
                    }}
                    className="rounded-[2px] border border-white/[0.07] px-1 py-[3px] flex flex-col items-center gap-[3px]"
                  >
                    {/* Header: Track Number + Status + Windows Folder Audio Import Button */}
                    <div className="w-full flex items-center justify-between gap-0.5 leading-none">
                      <span
                        style={{ color: isFeedback ? '#ff6c5c' : '#ede9df' }}
                        className="text-[9.5px] font-display font-extrabold"
                      >
                        {trackNum}
                      </span>
                      <span
                        style={{
                          color: isFeedback
                            ? 'var(--case-danger)'
                            : isActivelyRec
                            ? 'var(--case-danger)'
                            : hasAudio
                            ? 'var(--case-ok)'
                            : '#878279',
                        }}
                        className="text-[6px] font-mono font-bold"
                      >
                        {isFeedback
                          ? 'FB!'
                          : isActivelyRec
                          ? 'REC'
                          : hasAudio
                          ? 'CINTA'
                          : 'VACÍA'}
                      </span>
                      <input
                        ref={(el) => {
                          trackFileInputRefs.current[tIdx] = el;
                        }}
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={handleTrackFileInput(tIdx as 0 | 1 | 2 | 3)}
                      />
                      <button
                        type="button"
                        onClick={() => trackFileInputRefs.current[tIdx]?.click()}
                        data-testid={`x15-track-${trackNum}-import-folder-btn`}
                        aria-label={`Importar archivo de audio (WAV, MP3, FLAC) en Pista ${trackNum}`}
                        title={`Importar WAV/MP3/FLAC directo en Pista ${trackNum} (TAPE OUT ${trackNum})`}
                        className="case-drawn-btn px-1 py-[1px] flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        <WindowsFolderIcon gradientId={`x15-win-folder-${trackNum}`} />
                      </button>
                    </div>

                    {/* Side-by-side GAIN (White Pointer) + PAN (Sky-Blue Pointer) */}
                    <div className="w-full grid grid-cols-2 gap-0.5 place-items-center">
                      <RotaryKnob
                        label="GAIN"
                        value={mon.gain}
                        min={0}
                        max={1}
                        defaultValue={0.7}
                        step={0.01}
                        capColor={isFeedback ? 'red' : 'dark'}
                        pointerColor="#f5f3ec"
                        tickColor="#e4e0d6"
                        size="xs"
                        darkPanel
                        formatValue={(v) => `${Math.round(v * 100)}%`}
                        onChange={(val) => updateMonmix(tIdx as 0 | 1 | 2 | 3, { gain: val })}
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`monmix:${trackNum}:gain`, touched)
                        }
                      />

                      <RotaryKnob
                        label="PAN"
                        value={mon.pan}
                        min={-1}
                        max={1}
                        defaultValue={tIdx % 2 === 0 ? -0.6 : 0.6}
                        step={0.05}
                        capColor="dark"
                        pointerColor="#4ea8e8"
                        tickColor="#e4e0d6"
                        size="xs"
                        centerDetent
                        darkPanel
                        formatValue={(v) =>
                          Math.abs(v) < 0.04
                            ? 'C'
                            : v < 0
                            ? `A${Math.round(Math.abs(v) * 10)}`
                            : `B${Math.round(v * 10)}`
                        }
                        onChange={(val) => updateMonmix(tIdx as 0 | 1 | 2 | 3, { pan: val })}
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`monmix:${trackNum}:pan`, touched)
                        }
                      />
                    </div>

                    {/* Output Track Interchangeable EQ Slot (empty by default, like Cutec) */}
                    <div
                      data-testid={`x15-monmix-track-${trackNum}-eq-slot`}
                      className="w-full pt-[2px] border-t border-white/[0.06] flex flex-col items-center gap-[2px]"
                    >
                      <div className="w-full flex items-center gap-[2px]">
                        <span className="text-[5.5px] font-mono font-bold text-[#9bc5ff] shrink-0">
                          EQ
                        </span>
                        <select
                          aria-label={`EQ Salida Pista ${trackNum}`}
                          data-testid={`x15-monmix-track-${trackNum}-eq-select`}
                          value={hasOutputEq ? outEqId : 'none'}
                          onChange={(e) => {
                            const nextId = e.target.value as MachineId | 'none';
                            if (nextId === 'none') {
                              updateMonmix(tIdx as 0 | 1 | 2 | 3, {
                                eqModelId: 'none',
                                eqLowMidGainDb: 0,
                                eqMidHighGainDb: 0,
                              });
                              return;
                            }
                            const nextCfg = resolveEqualizerModuleConfig(nextId).config;
                            const nLim = nextCfg.gainRangeDb.value;
                            const isFixed =
                              nextCfg.topology === 'two-band-shelving' ||
                              nextCfg.topology === 'two-band-bass-treble' ||
                              nextCfg.topology === 'two-band-shelf-peak' ||
                              nextCfg.topology === 'single-band-high-shelf';
                            updateMonmix(tIdx as 0 | 1 | 2 | 3, {
                              eqModelId: nextId,
                              eqLowMidGainDb: Math.max(
                                -nLim,
                                Math.min(nLim, mon.eqLowMidGainDb ?? 0)
                              ),
                              eqMidHighGainDb: Math.max(
                                -nLim,
                                Math.min(nLim, mon.eqMidHighGainDb ?? 0)
                              ),
                              eqLowMidFreqHz: isFixed
                                ? nextCfg.lowShelfCornerHz?.value ?? 100
                                : Math.max(
                                    nextCfg.lowMidMinHz.value,
                                    Math.min(nextCfg.lowMidMaxHz.value, mon.eqLowMidFreqHz ?? 250)
                                  ),
                              eqMidHighFreqHz: isFixed
                                ? nextCfg.highPeakCenterHz?.value ??
                                  nextCfg.highShelfCornerHz?.value ??
                                  10000
                                : Math.max(
                                    nextCfg.midHighMinHz.value,
                                    Math.min(
                                      nextCfg.midHighMaxHz.value,
                                      mon.eqMidHighFreqHz ?? 3000
                                    )
                                  ),
                            });
                          }}
                          title={`Agregar EQ intercambiable a la salida de Pista ${trackNum} (sin alterar grabación)`}
                          className={`case-select ${
                            !hasOutputEq ? 'case-select-bypass' : ''
                          } flex-1 min-w-0 h-[14px] px-0.5 py-0 text-[6px] font-mono cursor-pointer leading-tight`}
                        >
                          <option value="none">Sin EQ (Salida)</option>
                          {eqModules.map((mod) => (
                            <option key={mod.modelId} value={mod.modelId}>
                              {mod.shortName}
                            </option>
                          ))}
                        </select>
                      </div>

                      {!hasOutputEq || !outEqCfg ? (
                        <div
                          data-testid={`x15-monmix-track-${trackNum}-eq-empty`}
                          className="w-full h-[18px] rounded-[2px] border border-dashed border-[#e84c22]/35 bg-[#101116]/65 px-1 flex items-center justify-center text-[6px] font-mono text-[#9c978d] text-center leading-none"
                        >
                          Slot EQ vacío
                        </div>
                      ) : outIsSingle ? (
                        <RotaryKnob
                          label="TONE"
                          value={Math.max(-outEqLim, Math.min(outEqLim, mon.eqMidHighGainDb ?? 0))}
                          min={-outEqLim}
                          max={outEqLim}
                          defaultValue={0}
                          step={0.5}
                          capColor="amber"
                          size="xs"
                          centerDetent
                          darkPanel
                          formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
                          onChange={(v) =>
                            updateMonmix(tIdx as 0 | 1 | 2 | 3, {
                              eqMidHighGainDb: v,
                              eqMidHighFreqHz: outEqCfg.highShelfCornerHz?.value ?? 10000,
                            })
                          }
                        />
                      ) : outIsTwoBandFixed ? (
                        <div className="w-full grid grid-cols-2 gap-0.5 place-items-center">
                          <RotaryKnob
                            label={outIsShelfPeak ? 'HI 4k' : 'TREB'}
                            value={Math.max(-outEqLim, Math.min(outEqLim, mon.eqMidHighGainDb ?? 0))}
                            min={-outEqLim}
                            max={outEqLim}
                            defaultValue={0}
                            step={0.5}
                            capColor="amber"
                            size="xs"
                            centerDetent
                            darkPanel
                            formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
                            onChange={(v) =>
                              updateMonmix(tIdx as 0 | 1 | 2 | 3, {
                                eqMidHighGainDb: v,
                                eqMidHighFreqHz:
                                  outEqCfg.highPeakCenterHz?.value ??
                                  outEqCfg.highShelfCornerHz?.value ??
                                  10000,
                              })
                            }
                          />
                          <RotaryKnob
                            label={outIsShelfPeak ? 'LO 300' : 'BASS'}
                            value={Math.max(-outEqLim, Math.min(outEqLim, mon.eqLowMidGainDb ?? 0))}
                            min={-outEqLim}
                            max={outEqLim}
                            defaultValue={0}
                            step={0.5}
                            capColor="grey"
                            size="xs"
                            centerDetent
                            darkPanel
                            formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
                            onChange={(v) =>
                              updateMonmix(tIdx as 0 | 1 | 2 | 3, {
                                eqLowMidGainDb: v,
                                eqLowMidFreqHz: outEqCfg.lowShelfCornerHz?.value ?? 100,
                              })
                            }
                          />
                        </div>
                      ) : (
                        <div className="w-full grid grid-cols-2 gap-x-0.5 gap-y-0 place-items-center">
                          <RotaryKnob
                            label="HI Hz"
                            value={Math.max(
                              outEqCfg.midHighMinHz.value,
                              Math.min(outEqCfg.midHighMaxHz.value, mon.eqMidHighFreqHz ?? 3000)
                            )}
                            min={outEqCfg.midHighMinHz.value}
                            max={outEqCfg.midHighMaxHz.value}
                            defaultValue={Math.round(
                              (outEqCfg.midHighMinHz.value + outEqCfg.midHighMaxHz.value) / 2
                            )}
                            step={50}
                            capColor="blue"
                            size="xs"
                            darkPanel
                            formatValue={(v) =>
                              v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}`
                            }
                            onChange={(v) =>
                              updateMonmix(tIdx as 0 | 1 | 2 | 3, { eqMidHighFreqHz: v })
                            }
                          />
                          <RotaryKnob
                            label={`HI ±${outEqLim}`}
                            value={Math.max(-outEqLim, Math.min(outEqLim, mon.eqMidHighGainDb ?? 0))}
                            min={-outEqLim}
                            max={outEqLim}
                            defaultValue={0}
                            step={0.5}
                            capColor="amber"
                            size="xs"
                            centerDetent
                            darkPanel
                            formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
                            onChange={(v) =>
                              updateMonmix(tIdx as 0 | 1 | 2 | 3, { eqMidHighGainDb: v })
                            }
                          />
                          <RotaryKnob
                            label="LO Hz"
                            value={Math.max(
                              outEqCfg.lowMidMinHz.value,
                              Math.min(outEqCfg.lowMidMaxHz.value, mon.eqLowMidFreqHz ?? 250)
                            )}
                            min={outEqCfg.lowMidMinHz.value}
                            max={outEqCfg.lowMidMaxHz.value}
                            defaultValue={Math.round(
                              (outEqCfg.lowMidMinHz.value + outEqCfg.lowMidMaxHz.value) / 2
                            )}
                            step={10}
                            capColor="blue"
                            size="xs"
                            darkPanel
                            formatValue={(v) =>
                              v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`
                            }
                            onChange={(v) =>
                              updateMonmix(tIdx as 0 | 1 | 2 | 3, { eqLowMidFreqHz: v })
                            }
                          />
                          <RotaryKnob
                            label={`LO ±${outEqLim}`}
                            value={Math.max(-outEqLim, Math.min(outEqLim, mon.eqLowMidGainDb ?? 0))}
                            min={-outEqLim}
                            max={outEqLim}
                            defaultValue={0}
                            step={0.5}
                            capColor="amber"
                            size="xs"
                            centerDetent
                            darkPanel
                            formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
                            onChange={(v) =>
                              updateMonmix(tIdx as 0 | 1 | 2 | 3, { eqLowMidGainDb: v })
                            }
                          />
                        </div>
                      )}
                    </div>

                    {/* Output Track Mono Insert Slot (`tape-${trackNum}:tape-playback`) */}
                    <div className="w-full flex items-center gap-[2px]">
                      <select
                        aria-label={`Insert Salida Pista ${trackNum}`}
                        data-testid={`x15-monmix-track-${trackNum}-insert-select`}
                        value={primaryTapeSlot.processorType}
                        disabled={!onSelectTapePlaybackSlotProcessor}
                        onChange={(e) =>
                          onSelectTapePlaybackSlotProcessor?.(
                            tIdx,
                            primaryTapeSlot.id,
                            e.target.value as UniversalProcessorType
                          )
                        }
                        title={`Insert mono de salida para Pista ${trackNum} (TAPE OUT / MONMIX)`}
                        className={`case-select ${
                          !tapeHasProc || primaryTapeSlot.bypassed ? 'case-select-bypass' : ''
                        } flex-1 min-w-0 h-[14px] px-0.5 py-0 text-[6px] font-mono cursor-pointer leading-tight`}
                      >
                        <option value="bypass">FX/EQ Out: Bypass</option>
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
                      {tapeHasProc && onEditTapePlaybackSlot && (
                        <button
                          type="button"
                          onClick={() => onEditTapePlaybackSlot(tIdx, primaryTapeSlot.id)}
                          title={`Editar ${tapeProcDesc.name}`}
                          className="case-drawn-btn px-[2px] py-0 text-[5.5px] font-mono font-bold cursor-pointer shrink-0"
                        >
                          Ed
                        </button>
                      )}
                      {tapeHasProc && onToggleChannelInsertBypass && (
                        <button
                          type="button"
                          onClick={() => onToggleChannelInsertBypass(primaryTapeSlot.id)}
                          style={
                            !primaryTapeSlot.bypassed
                              ? {
                                  backgroundColor: 'var(--case-ok)',
                                  color: 'var(--case-ok-ink)',
                                  borderColor: 'var(--case-border)',
                                }
                              : undefined
                          }
                          className={`${
                            primaryTapeSlot.bypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                          } px-[2px] py-0 text-[5.5px] font-mono font-bold cursor-pointer shrink-0`}
                        >
                          {primaryTapeSlot.bypassed ? 'B' : 'O'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* LOWER HALF: Left (CH A/B Switches + Inserts + Twin Faders + Center Dual LED Bridge) | Right (Dynamic Pre-Rec EQs + REC TRACK A/B) */}
          <div className="grid grid-cols-1 md:grid-cols-[1.24fr_0.86fr] gap-1.5 flex-1">
            {/* Sub-column 1: CH A & B Input Selectors + Inserts + Twin Faders Flanking Dual Peak LED Bridge */}
            <div className="flex flex-col justify-between gap-1">
              <div className="grid grid-cols-2 gap-1">
                {renderChannelControlsHeader(0)}
                {renderChannelControlsHeader(1)}
              </div>

              <div className="rounded-[2px] border border-white/[0.07] bg-[#111216]/90 px-1.5 py-1 grid grid-cols-[1fr_68px_1fr] items-center gap-1 flex-1">
                {/* Fader Canal A */}
                <div className="flex flex-col items-center">
                  <LinearFader
                    label="CHAN A"
                    value={chA.fader}
                    defaultValue={0.7}
                    variant="x15"
                    compact
                    onChange={(val) => updateChannelExt(0, { fader: val })}
                    onTouchChange={(touched) => onAutomationTouch?.('ch:1:fader', touched)}
                  />
                </div>

                {/* Central Vertical Dual -20..+6 dB Peak LED Meter Bridge */}
                <FostexX15DualLedMeter
                  isOffA={isOffA}
                  isOffB={isOffB}
                  isRemixA={chA.inputSelect === 'remix'}
                  isRemixB={chB.inputSelect === 'remix'}
                  initialLedLevelA={initLedLevelA}
                  initialLedLevelB={initLedLevelB}
                  initialLedPeakA={initLedPeakA}
                  initialLedPeakB={initLedPeakB}
                  initialMeterClipA={initMeterClipA}
                  initialMeterClipB={initMeterClipB}
                  fallbackLevelA={inputSignalLevels[0] ?? 0}
                  fallbackLevelB={inputSignalLevels[1] ?? 0}
                  subscribeLiveTelemetry={subscribeLiveTelemetry}
                  subscribeChannelInputSignal={subscribeChannelInputSignal}
                />

                {/* Fader Canal B */}
                <div className="flex flex-col items-center">
                  <LinearFader
                    label="CHAN B"
                    value={chB.fader}
                    defaultValue={0.7}
                    variant="x15"
                    compact
                    onChange={(val) => updateChannelExt(1, { fader: val })}
                    onTouchChange={(touched) => onAutomationTouch?.('ch:2:fader', touched)}
                  />
                </div>
              </div>
            </div>

            {/* Sub-column 2: Pre-Record Interchangeable EQ Knobs (CH A & CH B) + REC TRACK A/B */}
            <div className="rounded-[2px] border border-white/[0.07] bg-[#111216]/85 p-1 flex flex-col justify-between gap-1">
              <div className="grid grid-cols-2 gap-1 flex-1">
                {([0, 1] as const).map((idx) => {
                  const xCh = idx === 0 ? chA : chB;
                  const chLetter = idx === 0 ? 'A' : 'B';
                  const validTracks: readonly [X15RecAssign, X15RecAssign, X15RecAssign] =
                    idx === 0 ? [1, 'safe', 3] : [2, 'safe', 4];
                  const activeEqId = xCh.eqModelId ?? 'fostex-x15';
                  const activeEqShort =
                    activeEqId === 'cutec-mr402'
                      ? 'BYP'
                      : activeEqId === 'fostex-x15'
                      ? ''
                      : resolveEqualizerModuleConfig(activeEqId).shortName;

                  return (
                    <div
                      key={chLetter}
                      data-testid={`x15-ch-${chLetter}-eq-panel`}
                      className="flex flex-col items-center justify-between gap-1 border-r last:border-r-0 border-white/[0.07] pr-1 last:pr-0"
                    >
                      <div className="flex flex-col items-center leading-none gap-[1px]">
                        <span className="text-[8px] font-display font-extrabold tracking-widest text-[#ede9df]">
                          CH {chLetter} EQ
                        </span>
                        {activeEqShort && (
                          <span className="text-[6px] font-mono text-[#9bc5ff]">
                            {activeEqShort}
                          </span>
                        )}
                      </div>

                      {renderChannelPreRecEqKnobs(idx)}

                      <div className="w-full flex flex-col items-center gap-0.5 pt-1 border-t border-white/[0.08]">
                        <span className="text-[7px] font-display font-bold tracking-wider text-[#ede9df] leading-none">
                          REC TRACK {chLetter}
                        </span>
                        <div
                          role="group"
                          aria-label={`REC TRACK Canal ${chLetter}`}
                          className="case-well grid grid-cols-3 gap-[2px] p-[2px] w-full rounded-[2px]"
                        >
                          {validTracks.map((opt) => {
                            const active = xCh.recAssign === opt;
                            const isSafe = opt === 'safe';
                            return (
                              <button
                                key={String(opt)}
                                type="button"
                                data-testid={`x15-rec-${chLetter}-${opt}`}
                                aria-pressed={active}
                                onClick={() => updateChannelExt(idx, { recAssign: opt })}
                                style={
                                  active
                                    ? {
                                        backgroundColor: isSafe ? '#434754' : '#e23828',
                                        color: '#ffffff',
                                      }
                                    : { color: '#9c978d' }
                                }
                                className="py-[2.5px] text-[7px] font-mono font-bold rounded-[1px] cursor-pointer leading-none"
                              >
                                {isSafe ? 'SAFE' : opt}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Bottom Silkscreen POWER & REC Vertical Pill LEDs matching real X-15 */}
              <div className="flex items-center justify-between gap-1 pt-1 border-t border-white/[0.08] text-[7px] font-mono leading-none">
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span
                      style={{
                        backgroundColor: '#9be82a',
                        boxShadow: '0 0 6px rgba(155, 232, 42, 0.8)',
                      }}
                      className="inline-block w-[4px] h-[10px] rounded-[2px] border border-black/50"
                    />
                    <span className="text-[#ede9df] font-bold tracking-wider">POWER</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      style={{
                        backgroundColor: isRecActive || isRecReady ? '#ef3324' : '#3d1512',
                        boxShadow:
                          isRecActive || isRecReady ? '0 0 6px rgba(239, 51, 36, 0.9)' : undefined,
                      }}
                      className={`inline-block w-[4px] h-[10px] rounded-[2px] border border-black/50 ${
                        isRecReady ? 'case-led-blink' : ''
                      }`}
                    />
                    <span
                      style={{
                        color: isRecActive || isRecReady ? '#ff5748' : '#ede9df',
                      }}
                      className="font-bold tracking-wider"
                    >
                      REC
                    </span>
                  </div>
                </div>
                <span className="text-[#9c978d]">2 EQ PRE-GRABACIÓN</span>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT HALF: Louver Counter + Ruby-Red Door + Brand Strip + Phones/Pitch + General Output LED Meter + Compact Timeline + Piano Keys */}
        <div className="x15-silkscreen-panel rounded-[3px] p-1 flex flex-col justify-between gap-1">
          {/* Top Ribbed Horizontal Louver Grille with Embedded Mechanical 3-Digit Counter & RESET */}
          <div className="x15-louver-grille rounded-[2px] px-2 py-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 bg-[#121317] px-1.5 py-0.5 rounded-[2px] border border-[#2b2d36]">
              <FostexLiveCounterLeaf
                initialPositionMeters={transport.positionMeters}
                initialZeroReferenceMeters={transport.zeroReferenceMeters}
                subscribeLiveTelemetry={subscribeLiveTelemetry}
              />
              <button
                type="button"
                onClick={onResetCounter}
                className="px-1.5 py-[2px] rounded-[1px] border border-white/15 bg-[#23252c] hover:bg-[#31343e] text-[7.5px] font-mono text-[#e8e3d8] cursor-pointer leading-none"
                title="Poner contador mecánico a 000"
              >
                RESET
              </button>
            </div>

            <div className="flex items-center gap-1.5 bg-[#121317]/90 px-1.5 py-0.5 rounded-[2px] border border-[#2b2d36]">
              <span className="text-[8px] font-mono text-[#c5c0b5] whitespace-nowrap">
                {activeProfile.shortName} · {cassette.lengthCode}
              </span>
              <button
                type="button"
                onClick={onOpenCassetteDialog}
                className="case-drawn-btn px-1.5 py-0 text-[7.5px] font-mono cursor-pointer leading-tight"
              >
                Cassettes
              </button>
            </div>
          </div>

          {/* Iconic Translucent Ruby-Red Acrylic Cassette Door with Raised Bottom Red Bevel Lip */}
          <div
            data-testid="x15-red-cassette-door"
            className="x15-cassette-red-door rounded-[3px] p-1 flex flex-col gap-0 relative overflow-hidden"
          >
            <FostexLiveCassetteDoorSvg
              cassette={cassette}
              initialReel={reelGeometry}
              subscribeLiveTelemetry={subscribeLiveTelemetry}
            />

            <div aria-hidden="true" className="x15-cassette-red-lip h-[9px] -mx-1 -mb-1" />
          </div>

          {/* Matte Charcoal Brand Strip Directly Under Cassette Door */}
          <div className="x15-brand-strip rounded-[2px] px-2.5 py-[2.5px] flex items-center justify-between gap-2">
            <span className="px-1.5 py-[1px] border border-white/35 text-[7px] font-mono font-bold tracking-wider text-[#e9e4d8] leading-none">
              DOLBY B NR
            </span>
            <span className="text-[9px] font-display font-bold tracking-[0.14em] text-[#ece7dc] leading-none">
              X-15 MULTITRACKER
            </span>
            <span
              style={{ color: '#e84c22' }}
              className="text-[11px] font-display font-extrabold tracking-[0.12em] leading-none"
            >
              FOSTEX
            </span>
          </div>

          {/* PHONES LEVEL + PITCH ±15% + General Output Stereo LED Meter (Display-Only, Sin Máster) */}
          <div className="rounded-[2px] border border-white/[0.07] bg-[#111216]/85 px-2 py-1 grid grid-cols-[auto_1fr_auto] items-center gap-2.5">
            <RotaryKnob
              label="PHONES"
              value={extension.phonesLevel}
              min={0}
              max={1}
              defaultValue={0}
              step={0.01}
              capColor="dark"
              pointerColor="#f5f3ec"
              tickColor="#e4e0d6"
              size="sm"
              darkPanel
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={onSetPhonesLevel}
              onTouchChange={(touched) => onAutomationTouch?.('master:phonesLevel', touched)}
            />

            <div className="flex flex-col gap-1 min-w-0">
              <div className="flex items-center justify-between text-[7.5px] font-mono">
                <span style={{ color: '#e84c22' }} className="font-bold">
                  PITCH (±15 %)
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="tabular-nums font-bold text-[#f1ede4]">
                    {liveTransportMeta.pitchFraction >= 0 ? '+' : ''}
                    {(liveTransportMeta.pitchFraction * 100).toFixed(1)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => onSetPitch(0)}
                    className="case-drawn-btn px-1 py-0 text-[7px] cursor-pointer leading-tight"
                  >
                    0%
                  </button>
                </div>
              </div>
              <input
                type="range"
                aria-label="Control de Pitch ±15%"
                data-testid="x15-pitch-slider"
                min={-0.15}
                max={0.15}
                step={0.005}
                value={liveTransportMeta.pitchFraction}
                onChange={(e) => onSetPitch(Number(e.target.value))}
                className="case-range w-full cursor-pointer"
              />
              <div className="flex items-center justify-between text-[6.5px] font-mono text-[#9c978d]">
                <span>-15%</span>
                <span>1⅞ ips (4,75 cm/s)</span>
                <span>+15%</span>
              </div>
            </div>

            <div className="pl-2 border-l border-white/[0.08] flex flex-col items-center">
              <MasterOutputLedMeter
                initialMeters={telemetry.masterMeters}
                initialPreFaderMeters={telemetry.masterPreFaderMeters}
                subscribeLiveTelemetry={subscribeLiveTelemetry}
                darkPanel
                hideModeToggle
                meterLabel="SALIDA L/R"
                testId="x15-general-output-led-meter"
              />
            </div>
          </div>

          {/* Relocated Compact Tape Timeline inside Right Deck */}
          <div data-testid="x15-compact-timeline" className="min-w-0">
            <TapeTimelinePanel
              cassette={cassette}
              transport={transport}
              subscribeLiveTelemetry={subscribeLiveTelemetry}
              tracks={tracks}
              signalActivity={signalActivity}
              loop={loop}
              loopError={loopError}
              nominalSpeedMetersPerSec={0.047625}
              counterDigits={3}
              onSeekMeters={onSeekMeters}
              onSetLoopIn={onSetLoopIn}
              onSetLoopOut={onSetLoopOut}
              onClearLoop={onClearLoop}
              onToggleLoop={onToggleLoop}
              variant="clarion"
            />
          </div>

          {/* Authentic Fostex X-15 Mechanical Transport Keys in Recessed Slots with Top Silkscreen Labels */}
          <div className="rounded-[2px] bg-[#131418] border border-[#252730] px-1.5 py-1 grid grid-cols-[1.65fr_repeat(5,1fr)] gap-1.5 items-end">
            {/* RECORD: Wide matte black horizontal lever with orange-red circular dot */}
            <div className="flex flex-col items-center gap-[3px]">
              <span className="text-[7px] font-display font-bold tracking-[0.12em] text-[#ede9df] leading-none">
                RECORD
              </span>
              <div className="x15-key-chute w-full h-[34px] p-[2px] pb-[4px] rounded-[2px] flex items-stretch">
                <button
                  type="button"
                  data-testid="transport-record-btn"
                  aria-label="RECORD"
                  aria-pressed={isRecActive || isRecReady}
                  onClick={onRecord}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onRecordReady();
                  }}
                  className={`x15-piano-key w-full h-full flex flex-col items-center justify-between pt-[5px] pb-[3px] px-1 cursor-pointer ${
                    isRecActive || isRecReady ? 'x15-piano-key-pressed' : ''
                  }`}
                  title="Iniciar grabación en las pistas seleccionadas (clic derecho: armar Record Ready)"
                >
                  <span
                    style={{
                      backgroundColor: isRecActive || isRecReady ? '#ff402e' : '#e84c22',
                      boxShadow:
                        isRecActive || isRecReady
                          ? '0 0 7px rgba(255, 64, 46, 0.95)'
                          : '0 0 2px rgba(232, 76, 34, 0.5)',
                    }}
                    className={`w-[5.5px] h-[5.5px] rounded-full ${
                      isRecReady ? 'case-led-blink' : ''
                    }`}
                  />
                  <span className="w-[82%] h-[2px] rounded-full bg-white/10" />
                </button>
              </div>
            </div>

            {/* PLAY: Narrow vertical black key with signature metallic silver top tab + play icon */}
            <div className="flex flex-col items-center gap-[3px]">
              <span className="text-[7px] font-display font-bold tracking-[0.08em] text-[#ede9df] leading-none">
                PLAY
              </span>
              <div className="x15-key-chute w-full h-[34px] p-[2px] pb-[4px] rounded-[2px] flex items-stretch">
                <button
                  type="button"
                  data-testid="transport-play-btn"
                  aria-label="PLAY"
                  aria-pressed={isPlayActive}
                  onClick={onPlay}
                  className={`x15-piano-key w-full h-full flex flex-col items-center justify-between pt-[2px] pb-[3px] px-[2px] cursor-pointer ${
                    isPlayActive ? 'x15-piano-key-pressed' : ''
                  }`}
                >
                  <span className="x15-play-silver-tab w-[72%] h-[11px] rounded-[1px] flex items-center justify-center">
                    <svg viewBox="0 0 10 10" className="w-[6.5px] h-[6.5px]" aria-hidden="true">
                      <polygon points="2.5,1.5 8.5,5 2.5,8.5" fill="#1b1d22" />
                    </svg>
                  </span>
                  <span
                    style={{
                      backgroundColor: isPlayActive ? '#7ce24e' : 'rgba(255, 255, 255, 0.12)',
                      boxShadow: isPlayActive ? '0 0 5px #7ce24e' : undefined,
                    }}
                    className="w-[65%] h-[2px] rounded-full"
                  />
                </button>
              </div>
            </div>

            {/* REWIND */}
            <div className="flex flex-col items-center gap-[3px]">
              <span className="text-[7px] font-display font-bold tracking-[0.06em] text-[#ede9df] leading-none">
                REWIND
              </span>
              <div className="x15-key-chute w-full h-[34px] p-[2px] pb-[4px] rounded-[2px] flex items-stretch">
                <button
                  type="button"
                  data-testid="transport-rew-btn"
                  aria-label="REWIND"
                  aria-pressed={isRewActive}
                  onClick={onRewind}
                  className={`x15-piano-key w-full h-full flex flex-col items-center justify-between pt-[4px] pb-[3px] px-[2px] cursor-pointer ${
                    isRewActive ? 'x15-piano-key-pressed' : ''
                  }`}
                >
                  <svg viewBox="0 0 16 10" className="w-[10px] h-[7px]" aria-hidden="true">
                    <polygon points="8,1.5 2.5,5 8,8.5" fill="#ede9df" />
                    <polygon points="14,1.5 8.5,5 14,8.5" fill="#ede9df" />
                  </svg>
                  <span
                    style={{
                      backgroundColor: isRewActive ? '#f1962b' : 'rgba(255, 255, 255, 0.12)',
                      boxShadow: isRewActive ? '0 0 5px #f1962b' : undefined,
                    }}
                    className="w-[65%] h-[2px] rounded-full"
                  />
                </button>
              </div>
            </div>

            {/* FFWD */}
            <div className="flex flex-col items-center gap-[3px]">
              <span className="text-[7px] font-display font-bold tracking-[0.08em] text-[#ede9df] leading-none">
                FFWD
              </span>
              <div className="x15-key-chute w-full h-[34px] p-[2px] pb-[4px] rounded-[2px] flex items-stretch">
                <button
                  type="button"
                  data-testid="transport-ff-btn"
                  aria-label="FFWD"
                  aria-pressed={isFfActive}
                  onClick={onFastForward}
                  className={`x15-piano-key w-full h-full flex flex-col items-center justify-between pt-[4px] pb-[3px] px-[2px] cursor-pointer ${
                    isFfActive ? 'x15-piano-key-pressed' : ''
                  }`}
                >
                  <svg viewBox="0 0 16 10" className="w-[10px] h-[7px]" aria-hidden="true">
                    <polygon points="2,1.5 7.5,5 2,8.5" fill="#ede9df" />
                    <polygon points="8,1.5 13.5,5 8,8.5" fill="#ede9df" />
                  </svg>
                  <span
                    style={{
                      backgroundColor: isFfActive ? '#f1962b' : 'rgba(255, 255, 255, 0.12)',
                      boxShadow: isFfActive ? '0 0 5px #f1962b' : undefined,
                    }}
                    className="w-[65%] h-[2px] rounded-full"
                  />
                </button>
              </div>
            </div>

            {/* STOP */}
            <div className="flex flex-col items-center gap-[3px]">
              <span className="text-[7px] font-display font-bold tracking-[0.08em] text-[#ede9df] leading-none">
                STOP
              </span>
              <div className="x15-key-chute w-full h-[34px] p-[2px] pb-[4px] rounded-[2px] flex items-stretch">
                <button
                  type="button"
                  data-testid="transport-stop-btn"
                  aria-label="STOP"
                  aria-pressed={isStopActive}
                  onClick={onStop}
                  className={`x15-piano-key w-full h-full flex flex-col items-center justify-between pt-[4.5px] pb-[3px] px-[2px] cursor-pointer ${
                    isStopActive ? 'x15-piano-key-pressed' : ''
                  }`}
                >
                  <span className="w-[6px] h-[6px] rounded-[0.5px] bg-[#ede9df]" />
                  <span
                    style={{
                      backgroundColor: isStopActive ? '#e3ddd1' : 'rgba(255, 255, 255, 0.12)',
                    }}
                    className="w-[65%] h-[2px] rounded-full"
                  />
                </button>
              </div>
            </div>

            {/* PAUSE */}
            <div className="flex flex-col items-center gap-[3px]">
              <span className="text-[7px] font-display font-bold tracking-[0.08em] text-[#ede9df] leading-none">
                PAUSE
              </span>
              <div className="x15-key-chute w-full h-[34px] p-[2px] pb-[4px] rounded-[2px] flex items-stretch">
                <button
                  type="button"
                  data-testid="transport-pause-btn"
                  aria-label="PAUSE"
                  aria-pressed={isPauseActive}
                  onClick={onPause}
                  className={`x15-piano-key w-full h-full flex flex-col items-center justify-between pt-[4.5px] pb-[3px] px-[2px] cursor-pointer ${
                    isPauseActive ? 'x15-piano-key-pressed' : ''
                  }`}
                >
                  <span className="flex items-center gap-[2px]">
                    <span className="w-[2px] h-[6px] bg-[#ede9df]" />
                    <span className="w-[2px] h-[6px] bg-[#ede9df]" />
                  </span>
                  <span
                    style={{
                      backgroundColor: isPauseActive ? '#f1962b' : 'rgba(255, 255, 255, 0.12)',
                      boxShadow: isPauseActive ? '0 0 5px #f1962b' : undefined,
                    }}
                    className="w-[65%] h-[2px] rounded-full"
                  />
                </button>
              </div>
            </div>
          </div>

          {recordingError && (
            <div
              role="alert"
              style={{
                backgroundColor: 'rgba(226, 56, 40, 0.16)',
                borderColor: 'var(--case-danger)',
                color: '#ffd7d2',
              }}
              className="px-2 py-0.5 rounded-[3px] border text-[8.5px] font-mono"
            >
              {recordingError}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
