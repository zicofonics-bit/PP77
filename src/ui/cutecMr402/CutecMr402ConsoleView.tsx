import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import {
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  type TrackSignalActivityTuple,
} from '../../cassette/TapeActivity';
import type { ReelGeometry } from '../../cassette/TapePosition';
import { formatMeterDb, vuRatioToVuDb } from '../../dsp/metering/ChannelMeter';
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
  getMonoInsertCatalog,
  getProcessorDescriptor,
  getStereoMasterCatalog,
  type UniversalProcessorDescriptor,
  type UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
  resolveEqualizerModuleConfig,
} from '../../machines/HardwareModuleCatalog';
import type { MachineId } from '../../machines/Machine';
import { resolveCutecMr402StateRouting } from '../../machines/cutecMr402/CutecMr402Routing';
import {
  createIdleCutecMr402Telemetry,
  formatCutecMechanicalCounter,
} from '../../machines/cutecMr402/CutecMr402System';
import type {
  CutecMr402ChannelState,
  CutecMr402ChannelStatus,
  CutecMr402InputSource,
  CutecMr402MonitorMode,
  CutecMr402SystemSessionExtension,
  CutecMr402TelemetryData,
} from '../../machines/cutecMr402/CutecMr402Types';
import { CUTEC_MR402_HARDWARE_CONFIG } from '../../machines/cutecMr402/CutecMr402Config';
import type {
  ProcessorRackSlotConfig,
  SendInsertTap,
  UniversalReturnChannelConfig,
} from '../../routing/UniversalRoutingTypes';
import type { LoopRangeState, TransportSnapshot } from '../../session/Session';
import type { TrackState } from '../../session/Track';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { ChannelInputLedMeter } from '../meters/ChannelInputLedMeter';
import { MasterOutputLedMeter } from '../meters/MasterOutputLedMeter';
import { vuLinearToNeedleAngle } from '../meters/VuMeter';
import { TapeTimelinePanel } from '../transport/TapeTimelinePanel';

const MR402_VU_TICKS = [
  { a: -42, label: '20', red: false },
  { a: -24, label: '10', red: false },
  { a: -8, label: '5', red: false },
  { a: 6, label: '3', red: false },
  { a: 18, label: '0', red: true },
  { a: 36, label: '+3', red: true },
].map((t) => {
  const rad = ((t.a - 90) * Math.PI) / 180;
  const cx = 60;
  const cy = 74;
  return {
    a: t.a,
    label: t.label,
    red: t.red,
    x1: cx + Math.cos(rad) * 46,
    y1: cy + Math.sin(rad) * 46,
    x2: cx + Math.cos(rad) * 52,
    y2: cy + Math.sin(rad) * 52,
    tx: cx + Math.cos(rad) * 39,
    ty: cy + Math.sin(rad) * 39,
  };
});

const HUB_TEETH = [0, 60, 120, 180, 240, 300] as const;
const IDLE_STAGE_METER = createIdleStageMeterTelemetry();
const FALLBACK_FX_SEND = {
  fxA: { gain: 0, insertTap: 'post-fx2' as SendInsertTap },
  fxB: { gain: 0, insertTap: 'post-fx2' as SendInsertTap },
};
const FALLBACK_MASTER_INSERT_SLOTS: readonly ProcessorRackSlotConfig[] = [
  {
    id: 'slot-master-eq',
    label: 'Master Slot 1',
    processorType: 'bypass',
    bypassed: true,
    params: {},
  },
  {
    id: 'slot-master-sat',
    label: 'Master Slot 2',
    processorType: 'bypass',
    bypassed: true,
    params: {},
  },
];

const CUTEC_MONO_CATEGORY_LABELS: ReadonlyArray<{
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

const CUTEC_STEREO_CATEGORY_LABELS: ReadonlyArray<{
  key: UniversalProcessorDescriptor['category'];
  label: string;
}> = [
  { key: 'time', label: 'Delay, Reverb y Rack (Estéreo)' },
  { key: 'modulation', label: 'Chorus, Flanger, Phaser y Mod (Estéreo)' },
  { key: 'spatial', label: 'Imagen Espacial (Estéreo)' },
  { key: 'saturation', label: 'Distorsión, Overdrive y Fuzz' },
  { key: 'pitch', label: 'Pitch y Octavadores' },
  { key: 'filter', label: 'Filtros, Auto-Wah y Ring Mod' },
  { key: 'dynamics', label: 'Compresión y Dinámica' },
  { key: 'eq', label: 'Ecualización de Estudio' },
];

const CUTEC_MASTERING_CATEGORY_LABELS: ReadonlyArray<{
  key: UniversalProcessorDescriptor['category'];
  label: string;
}> = [
  { key: 'eq', label: 'Ecualización y Mastering (Estéreo)' },
  { key: 'dynamics', label: 'Compresión, Limitación y Mastering' },
  { key: 'saturation', label: 'Saturación de Cinta, Calidez y Distorsión' },
  { key: 'spatial', label: 'Imagen Espacial M/S y Profundidad (Estéreo)' },
  { key: 'time', label: 'Reverb, Delay y Rack (Estéreo)' },
  { key: 'modulation', label: 'Chorus, Flanger, Phaser y Mod (Estéreo)' },
  { key: 'filter', label: 'Filtros, Auto-Wah y Ring Mod' },
  { key: 'pitch', label: 'Pitch y Octavadores' },
];

interface CutecVuMeterProps {
  channelNumber: 1 | 2 | 3 | 4;
  level: number;
  mode: CutecMr402ChannelStatus;
  powerOn: boolean;
}

/**
 * Vúmetro analógico individual del CUTEC MR402 (1983):
 * Marco biselado color crema con escala -20..+3 VU, línea roja horizontal característica
 * e iluminación cálida marfil cuando POWER está encendido.
 */
const CutecVuDialStaticBackground = React.memo(() => (
  <>
    <path
      d="M 18 50 A 56 56 0 0 1 78 24"
      fill="none"
      stroke="#1b1712"
      strokeWidth="1.7"
      strokeLinecap="round"
    />
    <path
      d="M 78 24 A 56 56 0 0 1 102 35"
      fill="none"
      stroke="#d43222"
      strokeWidth="2.6"
      strokeLinecap="round"
    />

    {/* Horizontal red baseline iconic to the MR402 VU dial */}
    <line
      x1="8"
      y1="54"
      x2="112"
      y2="54"
      stroke="#d43222"
      strokeWidth="2.1"
    />

    {MR402_VU_TICKS.map((t) => (
      <g key={t.label}>
        <line
          x1={t.x1}
          y1={t.y1}
          x2={t.x2}
          y2={t.y2}
          stroke={t.red ? '#d43222' : '#1b1712'}
          strokeWidth={t.red ? '1.6' : '1.2'}
        />
        <text
          x={t.tx}
          y={t.ty}
          textAnchor="middle"
          dominantBaseline="middle"
          fontSize="7"
          fontWeight="700"
          fontFamily="JetBrains Mono, monospace"
          fill={t.red ? '#d43222' : '#1b1712'}
        >
          {t.label}
        </text>
      </g>
    ))}

    <text
      x="60"
      y="64"
      textAnchor="middle"
      fontSize="10.5"
      fontWeight="800"
      fontFamily="Chakra Petch, sans-serif"
      fill="#1b1712"
      opacity="0.92"
    >
      VU
    </text>
  </>
));

const CutecVuDialPivotCap = React.memo(() => (
  <>
    <circle
      cx="60"
      cy="74"
      r="8"
      fill="#25211d"
      stroke="#14110e"
      strokeWidth="1"
    />
    <circle cx="60" cy="74" r="3" fill="#cfc7b4" />
  </>
));

const CutecAnalogVuMeter: React.FC<CutecVuMeterProps> = React.memo(
  ({ channelNumber, level, mode, powerOn }) => {
    const effectiveLevel = powerOn ? level : 0;
    const angle = vuLinearToNeedleAngle(effectiveLevel);
    const vuDb = vuRatioToVuDb(effectiveLevel);
    const modeLabel = mode === 'record' ? 'REC' : mode === 'send' ? 'SEND' : 'PLAY';

    return (
      <div
        data-testid={`cutec-vu-${channelNumber}`}
        className="flex flex-col items-center select-none w-full"
      >
        <div
          style={{
            backgroundColor: 'var(--case-vu-frame)',
            borderColor: '#3a342c',
            boxShadow:
              'inset 0 1px 0 rgba(255, 255, 255, 0.75), 0 1px 2px rgba(0, 0, 0, 0.42)',
            contain: 'layout style',
          }}
          className="relative w-full h-[46px] rounded-[2px] p-[2.5px] border-[1.5px]"
        >
          <div
            className="relative w-full h-full rounded-[1px] overflow-hidden"
            style={{
              backgroundColor: powerOn ? '#f4eedb' : '#857f70',
              backgroundImage: powerOn
                ? 'radial-gradient(circle at 50% 82%, #fdf8e8 0%, #f1ead4 62%, #d8cfb6 100%)'
                : 'radial-gradient(circle at 50% 82%, #928c7d 0%, #6f695b 100%)',
              border: '1px solid rgba(25, 22, 18, 0.65)',
              boxShadow: powerOn
                ? 'inset 0 1px 3px rgba(0, 0, 0, 0.28), 0 0 4px rgba(244, 238, 219, 0.3)'
                : 'inset 0 2px 4px rgba(0, 0, 0, 0.45)',
              contain: 'layout style paint',
            }}
          >
            <svg viewBox="0 0 120 76" className="w-full h-full">
              <CutecVuDialStaticBackground />

              <text
                x="10"
                y="68"
                textAnchor="start"
                fontSize="7"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill="#29241d"
                opacity="0.82"
              >
                {modeLabel}
              </text>

              <text
                x="110"
                y="68"
                textAnchor="end"
                fontSize="7"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill="#29241d"
                opacity="0.82"
              >
                {powerOn ? formatMeterDb(vuDb) : 'OFF'}
              </text>

              <g
                style={{
                  transform: `rotate(${angle.toFixed(2)}deg)`,
                  transformOrigin: '60px 74px',
                  transformBox: 'view-box',
                  transition: 'transform 55ms linear',
                  willChange: 'transform',
                }}
              >
                <line
                  x1="60"
                  y1="74"
                  x2="60"
                  y2="16"
                  stroke="#181410"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                />
              </g>

              <CutecVuDialPivotCap />
            </svg>
          </div>
        </div>
      </div>
    );
  }
);

function computeCutecVuVisualSignature(
  level: number,
  mode: CutecMr402ChannelStatus,
  powerOn: boolean
): string {
  if (!powerOn) return `OFF|${mode}`;
  const qAngle = Math.round(vuLinearToNeedleAngle(level) * 10);
  const dbText = formatMeterDb(vuRatioToVuDb(level));
  return `${qAngle}|${dbText}|${mode}`;
}

const CutecLiveAnalogVuMeter: React.FC<{
  channelIndex: 0 | 1 | 2 | 3;
  channelNumber: 1 | 2 | 3 | 4;
  initialLevel: number;
  initialMode: CutecMr402ChannelStatus;
  powerOn: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(
  ({
    channelIndex,
    channelNumber,
    initialLevel,
    initialMode,
    powerOn,
    subscribeLiveTelemetry,
  }) => {
    const [vu, setVu] = useState<{
      level: number;
      mode: CutecMr402ChannelStatus;
      sig: string;
    }>(() => ({
      level: initialLevel,
      mode: initialMode,
      sig: computeCutecVuVisualSignature(initialLevel, initialMode, powerOn),
    }));
    const vuRef = useRef(vu);
    vuRef.current = vu;

    useEffect(() => {
      const nextSig = computeCutecVuVisualSignature(initialLevel, initialMode, powerOn);
      const prev = vuRef.current;
      if (prev.sig === nextSig) return;
      const next = { level: initialLevel, mode: initialMode, sig: nextSig };
      vuRef.current = next;
      setVu(next);
    }, [initialLevel, initialMode, powerOn]);

    useEffect(() => {
      if (!subscribeLiveTelemetry) return;
      return subscribeLiveTelemetry((live) => {
        const ct = live.telemetry.cutecTelemetry;
        if (!ct) return;
        const nextLevel = ct.vuLevels[channelIndex] ?? 0;
        const nextMode = ct.vuModes[channelIndex] ?? initialMode;
        const nextSig = computeCutecVuVisualSignature(nextLevel, nextMode, powerOn);
        if (vuRef.current.sig === nextSig) return;
        const next = { level: nextLevel, mode: nextMode, sig: nextSig };
        vuRef.current = next;
        setVu(next);
      });
    }, [subscribeLiveTelemetry, channelIndex, initialMode, powerOn]);

    return (
      <CutecAnalogVuMeter
        channelNumber={channelNumber}
        level={vu.level}
        mode={vu.mode}
        powerOn={powerOn}
      />
    );
  }
);

const CutecLiveRecInterlockAlert: React.FC<{
  initialFlash: boolean;
  recordingError: string | null;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialFlash, recordingError, subscribeLiveTelemetry }) => {
  const [flash, setFlash] = useState(initialFlash);
  const flashRef = useRef(flash);
  flashRef.current = flash;

  useEffect(() => {
    if (flashRef.current === initialFlash) return;
    flashRef.current = initialFlash;
    setFlash(initialFlash);
  }, [initialFlash]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = Boolean(live.telemetry.cutecTelemetry?.recordInterlockFlash);
      if (flashRef.current === next) return;
      flashRef.current = next;
      setFlash(next);
    });
  }, [subscribeLiveTelemetry]);

  if (!flash && !recordingError) return null;

  return (
    <div
      role="alert"
      data-testid="cutec-interlock-alert"
      style={{
        backgroundColor: 'rgba(217, 56, 41, 0.22)',
        borderColor: 'var(--case-danger)',
        color: '#ffe8e5',
      }}
      className="mx-2 mt-1 px-2.5 py-0.5 rounded-[3px] border text-[9.5px] font-mono flex flex-wrap items-center justify-between gap-2"
    >
      <span>
        {recordingError ??
          'Enclavamiento mecánico MR402: pulsá PLAY + REC simultáneamente para iniciar la grabación (o REMOTE FOOTSWITCH durante PLAY).'}
      </span>
    </div>
  );
});

const CutecLiveBounceIndicator: React.FC<{
  bounceRoutingActive: boolean;
  initialActive: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ bounceRoutingActive, initialActive, subscribeLiveTelemetry }) => {
  const [active, setActive] = useState(initialActive);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    if (activeRef.current === initialActive) return;
    activeRef.current = initialActive;
    setActive(initialActive);
  }, [initialActive]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = Boolean(live.telemetry.cutecTelemetry?.bounceHfCompensationActive);
      if (activeRef.current === next) return;
      activeRef.current = next;
      setActive(next);
    });
  }, [subscribeLiveTelemetry]);

  if (!bounceRoutingActive && !active) return null;

  return (
    <div
      data-testid="cutec-bounce-hf-indicator"
      style={{
        backgroundColor: active
          ? 'rgba(240, 112, 28, 0.25)'
          : 'rgba(22, 20, 18, 0.55)',
        borderColor: active ? '#f0701c' : '#639ce6',
        color: '#f6f3eb',
      }}
      className="mx-1 rounded-[2px] border px-1 py-[2px] text-[7px] font-mono leading-tight text-center"
    >
      Bounce SEND → REC: HF comp. activa
    </div>
  );
});

const CutecLiveMemStopLabel: React.FC<{
  initialTriggered: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialTriggered, subscribeLiveTelemetry }) => {
  const [triggered, setTriggered] = useState(initialTriggered);
  const triggeredRef = useRef(triggered);
  triggeredRef.current = triggered;

  useEffect(() => {
    if (triggeredRef.current === initialTriggered) return;
    triggeredRef.current = initialTriggered;
    setTriggered(initialTriggered);
  }, [initialTriggered]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = Boolean(live.telemetry.cutecTelemetry?.memoryStopTriggered);
      if (triggeredRef.current === next) return;
      triggeredRef.current = next;
      setTriggered(next);
    });
  }, [subscribeLiveTelemetry]);

  return <>MEM STOP{triggered ? ' (000)' : ''}</>;
});

const CutecLiveCounterLeaf: React.FC<{
  initialDigits?: string;
  initialPositionMeters: number;
  initialZeroReferenceMeters: number;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(
  ({
    initialDigits,
    initialPositionMeters,
    initialZeroReferenceMeters,
    subscribeLiveTelemetry,
  }) => {
    const [text, setText] = useState(
      () =>
        initialDigits ||
        formatCutecMechanicalCounter(initialPositionMeters, initialZeroReferenceMeters)
    );
    const textRef = useRef(text);
    textRef.current = text;

    useEffect(() => {
      const next =
        initialDigits ||
        formatCutecMechanicalCounter(initialPositionMeters, initialZeroReferenceMeters);
      if (textRef.current === next) return;
      textRef.current = next;
      setText(next);
    }, [initialDigits, initialPositionMeters, initialZeroReferenceMeters]);

    useEffect(() => {
      if (!subscribeLiveTelemetry) return;
      return subscribeLiveTelemetry((live) => {
        const next =
          live.telemetry.cutecTelemetry?.mechanicalCounterDigits ||
          formatCutecMechanicalCounter(
            live.transport.positionMeters,
            live.transport.zeroReferenceMeters
          );
        if (textRef.current === next) return;
        textRef.current = next;
        setText(next);
      });
    }, [subscribeLiveTelemetry]);

    return <>{text}</>;
  }
);

const mapCutecPackR = (rMeters: number): number =>
  17 + Math.max(0, Math.min(1, (rMeters - 0.011) / 0.014)) * 16;

const CutecLiveCassetteSvg: React.FC<{
  cassetteLabel: string;
  cassetteLengthCode: string;
  powerOn: boolean;
  cassetteInserted: boolean;
  initialReelGeometry: ReelGeometry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(
  ({
    cassetteLabel,
    cassetteLengthCode,
    powerOn,
    cassetteInserted,
    initialReelGeometry,
    subscribeLiveTelemetry,
  }) => {
    const leftSpoolRef = useRef<SVGGElement>(null);
    const rightSpoolRef = useRef<SVGGElement>(null);
    const supplyPackRef = useRef<SVGCircleElement>(null);
    const takeUpPackRef = useRef<SVGCircleElement>(null);
    const angleLRef = useRef(0);
    const angleRRef = useRef(0);
    const velRef = useRef({
      velL: initialReelGeometry.supplyAngularVelocityRadPerSec,
      velR: initialReelGeometry.takeUpAngularVelocityRadPerSec,
    });
    const lastPackPxRef = useRef({
      supply: mapCutecPackR(initialReelGeometry.supplyRadiusMeters),
      takeUp: mapCutecPackR(initialReelGeometry.takeUpRadiusMeters),
    });

    const [isSpinning, setIsSpinning] = useState<boolean>(
      () =>
        powerOn &&
        cassetteInserted &&
        (Math.abs(initialReelGeometry.supplyAngularVelocityRadPerSec) > 1e-4 ||
          Math.abs(initialReelGeometry.takeUpAngularVelocityRadPerSec) > 1e-4)
    );
    const isSpinningRef = useRef(isSpinning);
    isSpinningRef.current = isSpinning;

    const applyReelGeometryToDom = useCallback(
      (reel: ReelGeometry) => {
        velRef.current.velL = reel.supplyAngularVelocityRadPerSec;
        velRef.current.velR = reel.takeUpAngularVelocityRadPerSec;
        const nextSpinning =
          powerOn &&
          cassetteInserted &&
          (Math.abs(reel.supplyAngularVelocityRadPerSec) > 1e-4 ||
            Math.abs(reel.takeUpAngularVelocityRadPerSec) > 1e-4);
        if (isSpinningRef.current !== nextSpinning) {
          isSpinningRef.current = nextSpinning;
          setIsSpinning(nextSpinning);
        }

        const nextSupply = mapCutecPackR(reel.supplyRadiusMeters);
        const nextTakeUp = mapCutecPackR(reel.takeUpRadiusMeters);
        if (Math.abs(nextSupply - lastPackPxRef.current.supply) >= 0.05) {
          lastPackPxRef.current.supply = nextSupply;
          supplyPackRef.current?.setAttribute('r', nextSupply.toFixed(2));
        }
        if (Math.abs(nextTakeUp - lastPackPxRef.current.takeUp) >= 0.05) {
          lastPackPxRef.current.takeUp = nextTakeUp;
          takeUpPackRef.current?.setAttribute('r', nextTakeUp.toFixed(2));
        }
      },
      [powerOn, cassetteInserted]
    );

    useEffect(() => {
      applyReelGeometryToDom(initialReelGeometry);
    }, [initialReelGeometry, applyReelGeometryToDom]);

    useEffect(() => {
      if (!subscribeLiveTelemetry) return;
      return subscribeLiveTelemetry((live) => {
        applyReelGeometryToDom(live.reelGeometry);
      });
    }, [subscribeLiveTelemetry, applyReelGeometryToDom]);

    useEffect(() => {
      if (!isSpinning) return;
      let rafId = 0;
      let cancelled = false;
      let lastTs = performance.now();
      const radToDeg = 180 / Math.PI;
      const tick = (now: number) => {
        if (cancelled) return;
        if (typeof document !== 'undefined' && document.hidden) {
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
      const startIfVisible = () => {
        if (cancelled || rafId !== 0) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        lastTs = performance.now();
        rafId = requestAnimationFrame(tick);
      };
      const onVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.hidden) {
          if (rafId !== 0) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
        } else {
          startIfVisible();
        }
      };
      startIfVisible();
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      return () => {
        cancelled = true;
        if (rafId !== 0) cancelAnimationFrame(rafId);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
      };
    }, [isSpinning]);

    const initialSupplyPackPx = mapCutecPackR(initialReelGeometry.supplyRadiusMeters);
    const initialTakeUpPackPx = mapCutecPackR(initialReelGeometry.takeUpRadiusMeters);

    return (
      <svg
        viewBox="0 0 280 100"
        className="w-full h-[92px] block rounded-[2px] border border-[#231b13] bg-[#141311]"
        style={{ contain: 'layout style paint' }}
        aria-label="Ventana de cassette CUTEC MR402"
      >
        <rect
          x="10"
          y="4"
          width="260"
          height="92"
          rx="4"
          fill="#141311"
          stroke="#3a332b"
          strokeWidth="1.2"
        />
        <rect x="30" y="11" width="220" height="20" rx="2" fill="#eee5d2" />
        <text
          x="38"
          y="24"
          fill="#191613"
          fontSize="8.5"
          fontFamily="monospace"
          fontWeight="bold"
        >
          {cassetteLabel.slice(0, 22)} · {cassetteLengthCode} · CrO₂
        </text>
        <rect
          x="30"
          y="35"
          width="220"
          height="44"
          rx="4"
          fill="#0b0a09"
          stroke="#2e2a25"
          strokeWidth="1"
        />

        <circle
          ref={supplyPackRef}
          cx="72"
          cy="56"
          r={initialSupplyPackPx}
          fill="#241b14"
          stroke="#413226"
          strokeWidth="1"
        />
        <g ref={leftSpoolRef}>
          <circle cx="72" cy="56" r="12.5" fill="#e2d9c8" stroke="#181512" strokeWidth="1.5" />
          <circle cx="72" cy="56" r="6.2" fill="#181512" />
          {HUB_TEETH.map((deg) => (
            <rect
              key={deg}
              x="70.8"
              y="45"
              width="2.4"
              height="4.8"
              fill="#181512"
              transform={`rotate(${deg} 72 56)`}
            />
          ))}
        </g>

        <circle
          ref={takeUpPackRef}
          cx="208"
          cy="56"
          r={initialTakeUpPackPx}
          fill="#241b14"
          stroke="#413226"
          strokeWidth="1"
        />
        <g ref={rightSpoolRef}>
          <circle cx="208" cy="56" r="12.5" fill="#e2d9c8" stroke="#181512" strokeWidth="1.5" />
          <circle cx="208" cy="56" r="6.2" fill="#181512" />
          {HUB_TEETH.map((deg) => (
            <rect
              key={deg}
              x="206.8"
              y="45"
              width="2.4"
              height="4.8"
              fill="#181512"
              transform={`rotate(${deg} 208 56)`}
            />
          ))}
        </g>

        <text
          x="140"
          y="91"
          textAnchor="middle"
          fill="#cfc7b8"
          fontSize="6.8"
          fontFamily="monospace"
        >
          3¾ ips (9,525 cm/s) · 2 Cabezales (Borrado + R/P) · Sin NR
        </text>
      </svg>
    );
  }
);

const CutecLiveRecLedDot: React.FC<{
  isRecActive: boolean;
  initialFlash: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ isRecActive, initialFlash, subscribeLiveTelemetry }) => {
  const [flash, setFlash] = useState(initialFlash);

  useEffect(() => {
    setFlash(initialFlash);
  }, [initialFlash]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = Boolean(live.telemetry.cutecTelemetry?.recordInterlockFlash);
      setFlash((prev) => (prev === next ? prev : next));
    });
  }, [subscribeLiveTelemetry]);

  return (
    <span
      style={{
        backgroundColor: isRecActive ? '#ef3324' : flash ? '#ff6a55' : '#9c2d23',
        boxShadow: isRecActive || flash ? '0 0 6px #ef3324' : undefined,
      }}
      className="w-2.5 h-[4px] rounded-full"
    />
  );
});

const CutecLiveRearRcaBay: React.FC<{
  initialLineOutLevels: readonly [number, number, number, number];
  initialMixdownOutLevels: readonly [number, number];
  remotePunchActive: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(
  ({
    initialLineOutLevels,
    initialMixdownOutLevels,
    remotePunchActive,
    subscribeLiveTelemetry,
  }) => {
    const [levels, setLevels] = useState<{
      lineOut: readonly [number, number, number, number];
      mixdown: readonly [number, number];
    }>(() => ({ lineOut: initialLineOutLevels, mixdown: initialMixdownOutLevels }));

    useEffect(() => {
      setLevels((prev) =>
        prev.lineOut.every((v, i) => v === initialLineOutLevels[i]) &&
        prev.mixdown[0] === initialMixdownOutLevels[0] &&
        prev.mixdown[1] === initialMixdownOutLevels[1]
          ? prev
          : { lineOut: initialLineOutLevels, mixdown: initialMixdownOutLevels }
      );
    }, [initialLineOutLevels, initialMixdownOutLevels]);

    useEffect(() => {
      if (!subscribeLiveTelemetry) return;
      return subscribeLiveTelemetry((live) => {
        const ct = live.telemetry.cutecTelemetry;
        if (!ct) return;
        setLevels((prev) =>
          prev.lineOut.every((v, i) => v === ct.lineOutLevels[i]) &&
          prev.mixdown[0] === ct.mixdownOutLevels[0] &&
          prev.mixdown[1] === ct.mixdownOutLevels[1]
            ? prev
            : {
                lineOut: [...ct.lineOutLevels] as [number, number, number, number],
                mixdown: [...ct.mixdownOutLevels] as [number, number],
              }
        );
      });
    }, [subscribeLiveTelemetry]);

    return (
      <div
        data-testid="cutec-rear-rca-bay"
        style={{ backgroundColor: '#262320', borderColor: '#191714' }}
        className="rounded-[3px] border px-2.5 py-[2.5px] flex flex-wrap items-center justify-between gap-2 text-[8px] font-mono text-[#dfd9cc] tabular-nums leading-tight"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-[#f0701c]">PANEL POSTERIOR RCA:</span>
          <span>LINE IN 1–4 (−20 dBV)</span>
          <span aria-hidden="true">·</span>
          <span>
            LINE OUT 1–4 (−20 dBV):{' '}
            {[0, 1, 2, 3]
              .map((i) => `${i + 1}:${Math.round((levels.lineOut[i] ?? 0) * 100)}%`)
              .join(' ')}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span>
            2× MIXDOWN OUT PARALELO (−20 dBV): L {Math.round((levels.mixdown[0] ?? 0) * 100)}% · R{' '}
            {Math.round((levels.mixdown[1] ?? 0) * 100)}%
          </span>
          <span aria-hidden="true">·</span>
          <span>REMOTE JACK ({remotePunchActive ? 'CERRADO' : 'ABIERTO'})</span>
        </div>
      </div>
    );
  }
);

export interface CutecMr402ConsoleViewProps {
  extension: CutecMr402SystemSessionExtension;
  cassette: CassetteState;
  transport: TransportSnapshot;
  reelGeometry: ReelGeometry;
  telemetry: KernelTelemetrySnapshot;
  tracks: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  audioInputDevices: readonly AudioInputDeviceInfo[];
  availablePhysicalInputs: number;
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
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onUpdateExtension: (
    updater: (prev: CutecMr402SystemSessionExtension) => CutecMr402SystemSessionExtension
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
  onPressRecordOnly: () => void;
  onPressPlayAndRecord: () => void;
  onToggleRemotePunch: () => void;
  onEjectCassette: () => void;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onResetCounter: () => void;
  onSetPitch: (pitchFraction: number) => void;
  onSetMasterFader: (level: number) => void;
  onSetPhonesLevel: (level: number) => void;
  onSeekMeters: (meters: number) => void;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
  onToggleLoop?: () => void;
  onOpenCassetteDialog: () => void;
  onAutomationTouch?: (target: string, touched: boolean) => void;
  channelInputInsertSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  channelPostEqSlotLists?: readonly (readonly ProcessorRackSlotConfig[])[];
  channelFxSends?: readonly {
    fxA: { gain: number; insertTap?: SendInsertTap };
    fxB: { gain: number; insertTap?: SendInsertTap };
  }[];
  onSelectChannelSlotProcessor?: (
    channelIndex: number,
    slotId: string,
    processorType: UniversalProcessorType
  ) => void;
  onToggleChannelInsertBypass?: (slotId: string) => void;
  onEditChannelInsertSlot?: (channelIndex: number, slotId: string) => void;
  onSwapChannelPostEqInserts?: (channelIndex: number) => void;
  onChannelFxSendChange?: (
    channelIndex: number,
    busId: 'fx-bus-1' | 'fx-bus-2',
    patch: { gain?: number; insertTap?: SendInsertTap }
  ) => void;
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
    patch: { volume?: number; mute?: boolean; solo?: boolean }
  ) => void;
  onUpdateSlotParams?: (
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ) => void;
  masterInsertSlots?: readonly ProcessorRackSlotConfig[];
  masterInsertChainBypassed?: boolean;
  onSelectMasterInsertProcessor?: (slotId: string, processorType: UniversalProcessorType) => void;
  onToggleMasterInsertBypass?: (slotId: string) => void;
  onEditMasterInsertSlot?: (slotId: string, slotIndex: number) => void;
  onToggleMasterChainBypass?: () => void;
}

export const CutecMr402ConsoleView: React.FC<CutecMr402ConsoleViewProps> = React.memo(({
  extension,
  cassette,
  transport,
  reelGeometry,
  telemetry,
  tracks,
  signalActivity = EMPTY_TRACK_SIGNAL_ACTIVITY,
  loop = { enabled: false, inMeters: null, outMeters: null },
  loopError = null,
  audioInputDevices,
  availablePhysicalInputs,
  micConnected,
  connectedDeviceSummary,
  inputSignalLevels = [0, 0, 0, 0],
  subscribeChannelInputSignal,
  recordingError,
  channelFxCounts = [0, 0, 0, 0],
  hasCustomPreOrEq = false,
  subscribeLiveTelemetry,
  onUpdateExtension,
  onChannelAudioInputChange,
  onDetectAudioDevices,
  onEnsureAudioDevices,
  onTriggerSynthNote,
  onImportTrackFile,
  onFocusChannelFx,
  onRestoreFactoryPreEq,
  onPressRecordOnly,
  onPressPlayAndRecord,
  onToggleRemotePunch,
  onEjectCassette,
  onPlay,
  onStop,
  onPause,
  onRewind,
  onFastForward,
  onResetCounter,
  onSetPitch,
  onSetMasterFader,
  onSetPhonesLevel,
  onSeekMeters,
  onSetLoopIn,
  onSetLoopOut,
  onClearLoop,
  onToggleLoop,
  onOpenCassetteDialog,
  onAutomationTouch,
  channelInputInsertSlotLists = [],
  channelPostEqSlotLists = [],
  channelFxSends = [],
  onSelectChannelSlotProcessor,
  onToggleChannelInsertBypass,
  onEditChannelInsertSlot,
  onSwapChannelPostEqInserts,
  onChannelFxSendChange,
  masterFxASlots = [],
  masterFxBSlots = [],
  masterFxABusChainBypassed = false,
  masterFxBBusChainBypassed = false,
  masterFxAReturn = null,
  masterFxBReturn = null,
  onChangeMasterFxProcessor,
  onToggleMasterFxBypass,
  onEditMasterFx,
  onUpdateMasterFxReturn,
  onUpdateSlotParams,
  masterInsertSlots,
  masterInsertChainBypassed = false,
  onSelectMasterInsertProcessor,
  onToggleMasterInsertBypass,
  onEditMasterInsertSlot,
  onToggleMasterChainBypass,
}) => {
  const initialCutecTel = telemetry.cutecTelemetry ?? createIdleCutecMr402Telemetry();

  const [liveTransportMeta, setLiveTransportMeta] = useState<{
    state: TransportSnapshot['state'];
    pitchFraction: number;
  }>(() => ({ state: transport.state, pitchFraction: transport.pitchFraction }));
  const liveTransportMetaRef = useRef(liveTransportMeta);
  liveTransportMetaRef.current = liveTransportMeta;

  useEffect(() => {
    const prev = liveTransportMetaRef.current;
    if (prev.state === transport.state && prev.pitchFraction === transport.pitchFraction) return;
    const next = { state: transport.state, pitchFraction: transport.pitchFraction };
    liveTransportMetaRef.current = next;
    setLiveTransportMeta(next);
  }, [transport.state, transport.pitchFraction]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextState = live.transport.state;
      const nextPitch = live.transport.pitchFraction;
      const prev = liveTransportMetaRef.current;
      if (prev.state === nextState && prev.pitchFraction === nextPitch) return;
      const next = { state: nextState, pitchFraction: nextPitch };
      liveTransportMetaRef.current = next;
      setLiveTransportMeta(next);
    });
  }, [subscribeLiveTelemetry]);

  const preampModules = useMemo(() => listPreampHardwareModules(), []);
  const eqCatalog = useMemo(() => listEqualizerHardwareModules(), []);
  const monoInsertGroups = useMemo(() => {
    const monoCatalog = getMonoInsertCatalog();
    return CUTEC_MONO_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: monoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
    })).filter((g) => g.items.length > 0);
  }, []);
  const stereoGroups = useMemo(() => {
    const stereoCatalog = getStereoMasterCatalog();
    return CUTEC_STEREO_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: stereoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
    })).filter((g) => g.items.length > 0);
  }, []);
  const masteringGroups = useMemo(() => {
    const stereoCatalog = getStereoMasterCatalog();
    return CUTEC_MASTERING_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: stereoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
    })).filter((g) => g.items.length > 0);
  }, []);
  const routingCheck = useMemo(() => resolveCutecMr402StateRouting(extension), [extension]);

  const updateChannelExt = (idx: 0 | 1 | 2 | 3, patch: Partial<CutecMr402ChannelState>) => {
    onUpdateExtension((prev) => {
      const nextChannels = prev.channels.map((ch, i) =>
        i === idx ? { ...ch, ...patch } : ch
      ) as CutecMr402SystemSessionExtension['channels'];
      return { ...prev, channels: nextChannels };
    });
  };

  const handleTrackFileInput =
    (trackIndex: 0 | 1 | 2 | 3) => (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) onImportTrackFile(trackIndex, file);
    };

  const activeProfile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];

  const isRecActive =
    extension.powerOn &&
    (liveTransportMeta.state === 'RECORD' ||
      (liveTransportMeta.state === 'PLAY' && extension.remotePunchActive));
  const isPlayActive = extension.powerOn && (liveTransportMeta.state === 'PLAY' || isRecActive);
  const isPauseActive =
    extension.powerOn &&
    (liveTransportMeta.state === 'PAUSE' || liveTransportMeta.state === 'RECORD_PAUSE');
  const isRewActive = extension.powerOn && liveTransportMeta.state === 'REWIND';
  const isFfActive = extension.powerOn && liveTransportMeta.state === 'FAST_FORWARD';
  const isStopActive = !extension.powerOn || liveTransportMeta.state === 'STOP';

  const bounceRoutingActive =
    extension.channels.some((c) => c.status === 'send') &&
    extension.channels.some((c) => c.status === 'record');

  return (
    <div
      data-testid="cutec-mr402-console-view"
      className="flex-1 flex flex-col min-w-0 machine-faceplate text-[var(--case-face-ink)]"
    >
      {/* Top Stamped Chassis Ventilation Louvers + Silkscreen Brand Lockup */}
      <div className="px-2 pt-1.5 pb-1 grid grid-cols-1 lg:grid-cols-[2.06fr_0.94fr] items-center gap-2 border-b border-black/35">
        <div className="flex items-center gap-2 min-w-0">
          <div
            aria-hidden="true"
            className="cutec-louver-grille flex-1 h-[16px] rounded-[1px] min-w-[120px]"
          />
          {hasCustomPreOrEq && onRestoreFactoryPreEq && (
            <button
              type="button"
              onClick={onRestoreFactoryPreEq}
              className="case-drawn-btn px-1.5 py-0 text-[8.5px] font-mono font-bold cursor-pointer whitespace-nowrap leading-tight shrink-0"
            >
              PRE/EQ fábrica
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              style={{ color: connectedDeviceSummary ? '#45c58d' : '#d8d2c6' }}
              className="text-[8.5px] font-mono truncate"
            >
              {connectedDeviceSummary
                ? `Placa: ${connectedDeviceSummary}`
                : '3¾ ips · CrO₂ · Sin NR'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <svg
              width="24"
              height="16"
              viewBox="0 0 28 18"
              aria-hidden="true"
              className="shrink-0 opacity-90"
            >
              <polygon
                points="2,16 10,2 18,16"
                fill="none"
                stroke="#f4efe4"
                strokeWidth="1.7"
              />
              <line x1="5" y1="11" x2="15" y2="11" stroke="#f4efe4" strokeWidth="1.5" />
              <line x1="20" y1="3" x2="20" y2="16" stroke="#f4efe4" strokeWidth="1.7" />
              <line x1="24" y1="3" x2="24" y2="16" stroke="#f4efe4" strokeWidth="1.7" />
            </svg>
            <div className="flex flex-col items-end leading-none">
              <span
                style={{ color: '#f6f3eb' }}
                className="font-display font-extrabold tracking-[0.14em] text-[12px] whitespace-nowrap"
              >
                CUTEC MR402
              </span>
              <span className="text-[7.5px] font-mono tracking-[0.1em] text-[#dcd5c7] whitespace-nowrap">
                MULTI RECORDER · 1983
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Mechanical Interlock Flash / Recording Alert */}
      <CutecLiveRecInterlockAlert
        initialFlash={initialCutecTel.recordInterlockFlash}
        recordingError={recordingError}
        subscribeLiveTelemetry={subscribeLiveTelemetry}
      />

      {/* Main Console Architecture: 4 Mint-Framed Channels + Center Sky-Blue Monitor/Master + Right Bronze-Door Deck */}
      <div className="p-1.5 grid grid-cols-1 xl:grid-cols-[1.46fr_0.72fr_0.82fr] gap-1.5 flex-1">
        {/* LEFT SECTION: 4 Taupe-Grey Channel Strips with Mint-Emerald Silkscreen Graphics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1">
          {extension.channels.map((ch, idx) => {
            const cIdx = idx as 0 | 1 | 2 | 3;
            const tr = tracks[idx];
            const hasTapeAudio = Boolean(tr && tr.recordings.length > 0);
            const selectorModel = buildChannelInputSelectorModel({
              audioInputDevices,
              audioInputDeviceId: ch.audioInputDeviceId,
              audioInputChannel: ch.audioInputChannel,
              defaultChannelFallback: ch.channelNumber,
              availablePhysicalInputs,
              includeTestSynth: true,
            });
            const vuLevel = initialCutecTel.vuLevels[idx] ?? 0;
            const vuMode = initialCutecTel.vuModes[idx] ?? ch.status;
            const preId = ch.preampModelId ?? 'cutec-mr402';

            const inSlots = channelInputInsertSlotLists[idx] ?? [];
            const primaryInSlot: ProcessorRackSlotConfig = inSlots[0] ?? {
              id: `slot-ch${ch.channelNumber}-access`,
              label: `CH ${ch.channelNumber} · Insert Input`,
              processorType: 'bypass',
              bypassed: false,
              params: {},
            };
            const extraInSlots = inSlots.slice(1);
            const inHasProc = primaryInSlot.processorType !== 'bypass';
            const inDesc = getProcessorDescriptor(primaryInSlot.processorType);

            const eqId = (ch.eqModelId ?? 'cutec-mr402') as MachineId;
            const hasActiveEq = eqId !== 'cutec-mr402';
            const eqResolved = resolveEqualizerModuleConfig(
              eqId,
              CUTEC_MR402_HARDWARE_CONFIG.equalizer
            );
            const eqCfg = eqResolved.config;
            const eqGainLimit = eqCfg.gainRangeDb.value;
            const isSingleTone = eqCfg.topology === 'single-band-high-shelf';
            const isShelfPeak = eqCfg.topology === 'two-band-shelf-peak';
            const isBaxandall = eqCfg.topology === 'two-band-shelving';
            const isBassTreble = eqCfg.topology === 'two-band-bass-treble';

            const rawPostEq = channelPostEqSlotLists[idx] ?? [];
            const postEqSlots: readonly ProcessorRackSlotConfig[] =
              rawPostEq.length >= 2
                ? rawPostEq.slice(0, 2)
                : [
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

            const chFx = channelFxSends[idx] ?? FALLBACK_FX_SEND;

            return (
              <div
                key={ch.channelNumber}
                data-testid={`cutec-channel-${ch.channelNumber}`}
                className="cutec-green-strip rounded-[2px] flex flex-col justify-between overflow-hidden"
              >
                {/* Vivid Mint-Emerald Top Header + Beveled VU Meter */}
                <div
                  style={{ backgroundColor: '#45c58d' }}
                  className="px-1.5 pt-1 pb-1.5 flex flex-col gap-1"
                >
                  <div className="flex items-center justify-between gap-1 leading-none">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onFocusChannelFx?.(idx)}
                        title={`Abrir patchbay externo C.A.S.E. para Canal ${ch.channelNumber}`}
                        className="px-1 py-0 rounded-[2px] bg-black/22 hover:bg-black/35 text-[7.5px] font-mono font-bold text-[#f6f3eb] cursor-pointer leading-tight"
                      >
                        FX{(channelFxCounts[idx] ?? 0) > 0 ? `(${channelFxCounts[idx]})` : ''}
                      </button>
                      <span className="text-[7.5px] font-mono font-bold text-[#0c261b]">
                        {ch.status === 'record'
                          ? isRecActive
                            ? 'GRAB'
                            : 'ARM'
                          : ch.status === 'send'
                          ? 'SEND'
                          : hasTapeAudio
                          ? 'CINTA'
                          : ''}
                      </span>
                    </div>
                    <span className="font-display font-extrabold text-[10.5px] tracking-[0.06em] text-[#ffffff] drop-shadow-[0_1px_0_rgba(0,0,0,0.25)] whitespace-nowrap">
                      TRACK {ch.channelNumber}
                    </span>
                  </div>

                  <CutecLiveAnalogVuMeter
                    channelIndex={cIdx}
                    channelNumber={ch.channelNumber}
                    initialLevel={vuLevel}
                    initialMode={vuMode}
                    powerOn={extension.powerOn}
                    subscribeLiveTelemetry={subscribeLiveTelemetry}
                  />
                </div>

                {/* 3 Tactile Square Pushbuttons: REC / PLAY / SEND */}
                <div className="px-1.5 pt-1 pb-0.5 flex flex-col gap-[2px] border-b border-black/25">
                  <div className="grid grid-cols-3 gap-1 text-center text-[7px] font-mono font-bold tracking-wider text-[#f3efe6] leading-none">
                    <span>REC</span>
                    <span>PLAY</span>
                    <span>SEND</span>
                  </div>
                  <div
                    role="group"
                    aria-label={`Estado Canal ${ch.channelNumber}`}
                    className="grid grid-cols-3 gap-1"
                  >
                    {(
                      ['record', 'play', 'send'] as const satisfies readonly CutecMr402ChannelStatus[]
                    ).map((st) => {
                      const active = ch.status === st;
                      const activeAccent =
                        st === 'record'
                          ? '#d93829'
                          : st === 'send'
                          ? '#f0701c'
                          : '#45c58d';
                      return (
                        <button
                          key={st}
                          type="button"
                          data-testid={`cutec-ch-${ch.channelNumber}-status-${st}`}
                          aria-pressed={active}
                          onClick={() => updateChannelExt(cIdx, { status: st })}
                          style={
                            active
                              ? {
                                  background:
                                    'linear-gradient(180deg, #b8b1a5 0%, #8f887c 100%)',
                                  borderColor: '#151311',
                                  boxShadow:
                                    'inset 0 1px 2px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255,255,255,0.12)',
                                  transform: 'translateY(1px)',
                                }
                              : {
                                  background:
                                    'linear-gradient(180deg, #ded8cc 0%, #aba498 100%)',
                                  borderColor: '#1f1c18',
                                  boxShadow:
                                    '0 2px 0 #1f1c18, inset 0 1px 0 rgba(255, 255, 255, 0.45)',
                                }
                          }
                          className="h-[14px] rounded-[2px] border flex items-center justify-center cursor-pointer"
                          title={
                            st === 'record'
                              ? 'REC: Grabar entrada y/o bus SEND hacia esta pista'
                              : st === 'play'
                              ? 'PLAY: Reproducir pista desde cinta hacia Mixdown / Monitor'
                              : 'SEND: Enviar pista al bus SEND (bounce con compensación HF)'
                          }
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              backgroundColor: active ? activeAccent : '#4c4740',
                              boxShadow: active ? `0 0 4px ${activeAccent}` : undefined,
                            }}
                            className="w-3 h-[3px] rounded-full"
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Recessed C.A.S.E. Input Source, Audio Interface & PRE Strip */}
                <div className="mx-1 mt-0.5 px-1 py-0.5 rounded-[2px] bg-[#2a2723]/75 border border-black/35 flex flex-col gap-[2px]">
                  <div className="flex items-center gap-0.5">
                    <div
                      role="group"
                      aria-label={`Entrada física Canal ${ch.channelNumber}`}
                      className="grid grid-cols-2 gap-[1px] p-[1px] rounded-[2px] bg-[#181614] shrink-0"
                    >
                      {(['mic', 'line'] as const satisfies readonly CutecMr402InputSource[]).map(
                        (src) => {
                          const active = ch.inputSource === src;
                          return (
                            <button
                              key={src}
                              type="button"
                              data-testid={`cutec-ch-${ch.channelNumber}-input-${src}`}
                              aria-pressed={active}
                              onClick={() => updateChannelExt(cIdx, { inputSource: src })}
                              style={
                                active
                                  ? {
                                      backgroundColor: '#f0701c',
                                      color: '#190a02',
                                    }
                                  : { color: '#ccc6ba' }
                              }
                              className="px-1 py-0 text-[7.5px] font-mono font-bold rounded-[1px] cursor-pointer whitespace-nowrap leading-[14px]"
                              title={
                                src === 'mic'
                                  ? 'Jack frontal ¼" MIC (−60 dBV)'
                                  : 'RCA posterior LINE IN (−20 dBV)'
                              }
                            >
                              {src === 'mic' ? 'MIC' : 'LINE'}
                            </button>
                          );
                        }
                      )}
                    </div>

                    <select
                      aria-label={`Fuente física Canal ${ch.channelNumber}`}
                      value={selectorModel.selectedValue}
                      onPointerDown={onEnsureAudioDevices}
                      onMouseDown={onEnsureAudioDevices}
                      onFocus={onEnsureAudioDevices}
                      onChange={(e) => {
                        const parsed = parseChannelInputSelectorValue(e.target.value);
                        if (!parsed) return;
                        onChannelAudioInputChange(idx, parsed.deviceId, parsed.inputChannel);
                      }}
                      className="flex-1 min-w-0 h-[16px] px-1 py-0 text-[7.5px] font-mono rounded-[2px] border border-black/50 bg-[#36322d] text-[#f4efe4] truncate cursor-pointer"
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
                        onClick={() => onTriggerSynthNote(220 * Math.pow(1.12246, idx * 2))}
                        className="px-1 h-[16px] rounded-[2px] bg-[#f0701c] text-[#190a02] border border-black/50 text-[7px] font-mono font-bold cursor-pointer shrink-0"
                        title="Disparar nota de prueba"
                      >
                        Nota
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onDetectAudioDevices}
                        className="px-1 h-[16px] rounded-[2px] bg-[#3d3833] text-[#f0ece3] border border-black/50 text-[7px] font-mono cursor-pointer shrink-0"
                        title="Detectar o conectar interfaz de audio"
                      >
                        Placa
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-[1fr_auto] gap-0.5 items-center">
                    <select
                      aria-label={`Módulo PRE Canal ${ch.channelNumber}`}
                      value={preId}
                      onChange={(e) =>
                        updateChannelExt(cIdx, { preampModelId: e.target.value as MachineId })
                      }
                      title="Módulo PRE C.A.S.E. (fábrica: CUTEC MR402 sin control TRIM)"
                      className="min-w-0 h-[15px] px-1 py-0 text-[7px] font-mono rounded-[2px] border border-black/45 bg-[#312d28] text-[#dfd9cd] truncate cursor-pointer"
                    >
                      {preampModules.map((mod) => (
                        <option key={mod.modelId} value={mod.modelId}>
                          PRE: {mod.shortName}
                        </option>
                      ))}
                    </select>
                    <label
                      className="px-1 h-[15px] flex items-center rounded-[2px] bg-[#3d3833] hover:bg-[#4b453f] text-[#f4efe4] border border-black/45 text-[7px] font-mono cursor-pointer whitespace-nowrap"
                      title={`Importar WAV/MP3 directo en Pista ${ch.channelNumber}`}
                    >
                      Imp P{ch.channelNumber}
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={handleTrackFileInput(cIdx)}
                      />
                    </label>
                  </div>
                </div>

                {/* 1) INSERT INPUT (MONO, POST-PREAMP / PRE-EQ) */}
                <div className="mx-1 mt-[2px] px-1 py-[2px] rounded-[2px] bg-[#2a2723]/70 border border-black/35 flex flex-col gap-[2px]">
                  <div className="flex items-center gap-[2px] w-full">
                    <span
                      title="INSERT INPUT mono individual (después de PRE y antes del slot EQ)"
                      className="text-[6px] font-mono font-bold text-[#dfd9cd] tracking-tight shrink-0"
                    >
                      INS IN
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
                      className={`case-select ${
                        !inHasProc || primaryInSlot.bypassed ? 'case-select-bypass' : ''
                      } flex-1 min-w-0 h-[15px] px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight`}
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
                        title={`Editar ${inDesc.name} y Wet/Dry`}
                        className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                      >
                        Ed.
                      </button>
                    )}
                    {inHasProc && onToggleChannelInsertBypass && (
                      <button
                        type="button"
                        data-testid={`channel-${ch.channelNumber}-insert-input-bypass`}
                        aria-label={`${primaryInSlot.bypassed ? 'Activar' : 'Desactivar'} ${inDesc.name}`}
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
                        } px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                      >
                        {primaryInSlot.bypassed ? 'BYP' : 'ON'}
                      </button>
                    )}
                  </div>
                  {extraInSlots.map((extraSlot, eIdx) => {
                    const eHas = extraSlot.processorType !== 'bypass';
                    const eDesc = getProcessorDescriptor(extraSlot.processorType);
                    return (
                      <div key={extraSlot.id} className="flex items-center gap-1 text-[6px] font-mono">
                        <button
                          type="button"
                          data-testid={`channel-${ch.channelNumber}-insert-edit-${eIdx + 1}`}
                          onClick={() => onEditChannelInsertSlot?.(idx, extraSlot.id)}
                          className="flex-1 min-w-0 text-left truncate text-[#f4efe4] hover:underline cursor-pointer"
                        >
                          In{eIdx + 2}: {eDesc.name}
                        </button>
                        {eHas && onToggleChannelInsertBypass && (
                          <button
                            type="button"
                            data-testid={`channel-${ch.channelNumber}-insert-input-bypass-${eIdx + 1}`}
                            onClick={() => onToggleChannelInsertBypass(extraSlot.id)}
                            className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0"
                          >
                            {extraSlot.bypassed ? 'BYP' : 'ON'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* 2) INTERCHANGEABLE EQ SLOT (EMPTY BY DEFAULT IN MR402; SAME CHAIN POSITION) */}
                <div
                  data-testid={`cutec-ch-${ch.channelNumber}-eq-slot`}
                  className="mx-1 mt-[2px] px-1 py-[2px] rounded-[2px] bg-[#2a2723]/75 border border-black/35 flex flex-col items-center gap-[2px]"
                >
                  <div className="flex items-center gap-[2px] w-full">
                    <span className="text-[6px] font-mono font-bold text-[#dfd9cd] shrink-0">
                      EQ
                    </span>
                    <select
                      aria-label={`Ecualizador intercambiable canal ${ch.channelNumber}`}
                      data-testid={`cutec-ch-${ch.channelNumber}-eq-select`}
                      value={eqId}
                      onChange={(e) => {
                        const nextId = e.target.value as MachineId;
                        if (nextId === 'cutec-mr402') {
                          updateChannelExt(cIdx, {
                            eqModelId: 'cutec-mr402',
                            eqLowMidFreqHz: 250,
                            eqLowMidGainDb: 0,
                            eqMidHighFreqHz: 3000,
                            eqMidHighGainDb: 0,
                          });
                          return;
                        }
                        const nextRes = resolveEqualizerModuleConfig(
                          nextId,
                          CUTEC_MR402_HARDWARE_CONFIG.equalizer
                        );
                        const nCfg = nextRes.config;
                        const nLim = nCfg.gainRangeDb.value;
                        const isFixed =
                          nCfg.topology === 'two-band-shelving' ||
                          nCfg.topology === 'two-band-bass-treble' ||
                          nCfg.topology === 'two-band-shelf-peak' ||
                          nCfg.topology === 'single-band-high-shelf';
                        updateChannelExt(cIdx, {
                          eqModelId: nextRes.modelId,
                          eqLowMidGainDb: Math.max(-nLim, Math.min(nLim, ch.eqLowMidGainDb ?? 0)),
                          eqMidHighGainDb: Math.max(-nLim, Math.min(nLim, ch.eqMidHighGainDb ?? 0)),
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
                      title="Elegir EQ intercambiable de otro modelo (sin EQ propio de fábrica en MR402)"
                      className={`case-select ${
                        !hasActiveEq ? 'case-select-bypass' : ''
                      } flex-1 min-w-0 h-[15px] px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight`}
                    >
                      <option value="cutec-mr402">Sin EQ (MR402)</option>
                      {eqCatalog.map((mod) => (
                        <option key={mod.modelId} value={mod.modelId}>
                          {mod.shortName} ·{' '}
                          {mod.topology === 'single-band-high-shelf'
                            ? 'Tone 10k'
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
                  </div>

                  {!hasActiveEq ? (
                    <div
                      data-testid={`cutec-ch-${ch.channelNumber}-eq-empty`}
                      className="w-full min-h-[26px] rounded-[2px] border border-dashed border-[#45c58d]/45 bg-[#1b1916]/65 px-1 flex items-center justify-center text-[6.5px] font-mono text-[#c2bbb0] text-center leading-tight"
                    >
                      Slot EQ vacío
                    </div>
                  ) : isSingleTone ? (
                    <RotaryKnob
                      label="Tone 10k"
                      value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqMidHighGainDb ?? 0))}
                      min={-eqGainLimit}
                      max={eqGainLimit}
                      defaultValue={0}
                      step={0.5}
                      size="xs"
                      capColor="amber"
                      centerDetent
                      formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
                      onChange={(v) =>
                        updateChannelExt(cIdx, {
                          eqMidHighGainDb: v,
                          eqMidHighFreqHz: eqCfg.highShelfCornerHz?.value ?? 10000,
                        })
                      }
                    />
                  ) : isShelfPeak || isBaxandall || isBassTreble ? (
                    <div className="grid grid-cols-2 gap-0.5 place-items-center w-full">
                      <RotaryKnob
                        label={isShelfPeak ? 'High 4k' : 'Treble 10k'}
                        value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqMidHighGainDb ?? 0))}
                        min={-eqGainLimit}
                        max={eqGainLimit}
                        defaultValue={0}
                        step={0.5}
                        size="xs"
                        capColor="amber"
                        centerDetent
                        formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
                        onChange={(v) =>
                          updateChannelExt(cIdx, {
                            eqMidHighGainDb: v,
                            eqMidHighFreqHz:
                              eqCfg.highPeakCenterHz?.value ?? eqCfg.highShelfCornerHz?.value ?? 10000,
                          })
                        }
                      />
                      <RotaryKnob
                        label={isShelfPeak ? 'Low 300' : 'Bass 100'}
                        value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqLowMidGainDb ?? 0))}
                        min={-eqGainLimit}
                        max={eqGainLimit}
                        defaultValue={0}
                        step={0.5}
                        size="xs"
                        capColor="grey"
                        centerDetent
                        formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
                        onChange={(v) =>
                          updateChannelExt(cIdx, {
                            eqLowMidGainDb: v,
                            eqLowMidFreqHz: eqCfg.lowShelfCornerHz?.value ?? 100,
                          })
                        }
                      />
                    </div>
                  ) : (
                    <div
                      data-testid={`cutec-ch-${ch.channelNumber}-eq-controls`}
                      className="grid grid-cols-2 gap-x-0.5 gap-y-0 place-items-center w-full"
                    >
                      <RotaryKnob
                        label="Hi Freq"
                        value={Math.max(
                          eqCfg.midHighMinHz.value,
                          Math.min(eqCfg.midHighMaxHz.value, ch.eqMidHighFreqHz ?? 3000)
                        )}
                        min={eqCfg.midHighMinHz.value}
                        max={eqCfg.midHighMaxHz.value}
                        defaultValue={Math.round((eqCfg.midHighMinHz.value + eqCfg.midHighMaxHz.value) / 2)}
                        step={50}
                        size="xs"
                        capColor="blue"
                        formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}Hz`)}
                        onChange={(v) => updateChannelExt(cIdx, { eqMidHighFreqHz: v })}
                      />
                      <RotaryKnob
                        label={`Hi ±${eqGainLimit}`}
                        value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqMidHighGainDb ?? 0))}
                        min={-eqGainLimit}
                        max={eqGainLimit}
                        defaultValue={0}
                        step={0.5}
                        size="xs"
                        capColor="amber"
                        centerDetent
                        formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
                        onChange={(v) => updateChannelExt(cIdx, { eqMidHighGainDb: v })}
                      />
                      <RotaryKnob
                        label="Lo Freq"
                        value={Math.max(
                          eqCfg.lowMidMinHz.value,
                          Math.min(eqCfg.lowMidMaxHz.value, ch.eqLowMidFreqHz ?? 250)
                        )}
                        min={eqCfg.lowMidMinHz.value}
                        max={eqCfg.lowMidMaxHz.value}
                        defaultValue={Math.round((eqCfg.lowMidMinHz.value + eqCfg.lowMidMaxHz.value) / 2)}
                        step={10}
                        size="xs"
                        capColor="blue"
                        formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`)}
                        onChange={(v) => updateChannelExt(cIdx, { eqLowMidFreqHz: v })}
                      />
                      <RotaryKnob
                        label={`Lo ±${eqGainLimit}`}
                        value={Math.max(-eqGainLimit, Math.min(eqGainLimit, ch.eqLowMidGainDb ?? 0))}
                        min={-eqGainLimit}
                        max={eqGainLimit}
                        defaultValue={0}
                        step={0.5}
                        size="xs"
                        capColor="amber"
                        centerDetent
                        formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
                        onChange={(v) => updateChannelExt(cIdx, { eqLowMidGainDb: v })}
                      />
                    </div>
                  )}
                </div>

                {/* 3) TWO INDEPENDENT POST-EQ MONO INSERTS (POST EQ 1 & 2) WITH 1⇄2 SWAP */}
                <div className="mx-1 mt-[2px] px-1 py-[2px] rounded-[2px] bg-[#2a2723]/70 border border-black/35 grid grid-cols-[1fr_auto] items-center gap-[2px]">
                  <span className="sr-only">INS POST EQ 1 / 2</span>
                  <div className="flex flex-col gap-[1px] min-w-0">
                    {postEqSlots.map((slot, sIdx) => {
                      const slotNum = sIdx + 1;
                      const hasProc = slot.processorType !== 'bypass';
                      const desc = getProcessorDescriptor(slot.processorType);
                      return (
                        <div key={slot.id} className="flex items-center gap-[2px] w-full">
                          <span className="text-[6px] font-mono font-bold text-[#dfd9cd] w-2 text-center shrink-0">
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
                            title={`INSERT POST EQ ${slotNum} (mono, después del EQ)`}
                            className={`case-select ${
                              !hasProc || slot.bypassed ? 'case-select-bypass' : ''
                            } flex-1 min-w-0 h-[14px] px-0.5 py-0 text-[6.5px] font-mono cursor-pointer leading-tight`}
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
                              title={`Editar ${desc.name} (Post EQ ${slotNum}) y Wet/Dry`}
                              className="case-drawn-btn px-[3px] py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                            >
                              Ed.
                            </button>
                          )}
                          {hasProc && onToggleChannelInsertBypass && (
                            <button
                              type="button"
                              data-testid={`channel-${ch.channelNumber}-posteq-${slotNum}-bypass`}
                              aria-label={`${slot.bypassed ? 'Activar' : 'Desactivar'} ${desc.name}`}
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
                              } px-[3px] py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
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
                      className="case-drawn-btn px-1 py-0.5 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                    >
                      1⇄2
                    </button>
                  )}
                </div>

                {/* 4) FX A & FX B SENDS + PRE FX / POST FX1 / POST FX2 TAPS */}
                <div className="mx-1 mt-[2px] px-1 py-[2px] rounded-[2px] bg-[#2a2723]/60 border border-black/30">
                  <div className="grid grid-cols-2 gap-1 w-full">
                    {(
                      [
                        {
                          busId: 'fx-bus-1' as const,
                          label: 'FX A',
                          testKey: 'fxa',
                          send: chFx.fxA,
                          cap: 'amber' as const,
                        },
                        {
                          busId: 'fx-bus-2' as const,
                          label: 'FX B',
                          testKey: 'fxb',
                          send: chFx.fxB,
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
                            className="case-select w-full h-[14px] px-0.5 py-0 text-[5.5px] font-mono text-center cursor-pointer leading-tight"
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

                {/* Compact Side-by-Side Rotary Controls: PAN (Orange) & OUT LVL (Ivory) */}
                <div className="px-1 py-0.5 grid grid-cols-2 gap-0.5 place-items-center">
                  <RotaryKnob
                    label="PAN"
                    value={ch.pan}
                    min={-1}
                    max={1}
                    defaultValue={0}
                    step={0.05}
                    capColor="amber"
                    size="xs"
                    centerDetent
                    formatValue={(v) =>
                      Math.abs(v) < 0.04
                        ? 'C'
                        : v < 0
                        ? `L${Math.round(Math.abs(v) * 10)}`
                        : `R${Math.round(v * 10)}`
                    }
                    onChange={(val) => updateChannelExt(cIdx, { pan: val })}
                    onTouchChange={(touched) =>
                      onAutomationTouch?.(`ch:${ch.channelNumber}:pan`, touched)
                    }
                  />
                  <RotaryKnob
                    label="OUT LVL"
                    value={ch.outputLevel}
                    min={0}
                    max={1}
                    defaultValue={0.75}
                    step={0.01}
                    capColor="ivory"
                    size="xs"
                    formatValue={(v) => `${(v * 10).toFixed(1)}`}
                    onChange={(val) => updateChannelExt(cIdx, { outputLevel: val })}
                    onTouchChange={(touched) =>
                      onAutomationTouch?.(`ch:${ch.channelNumber}:tapeCueGain`, touched)
                    }
                  />
                </div>

                {/* Mint Header Wedge + 45 mm Vertical RECORD LEVEL Fader + Real-Time Channel LED Meter */}
                <div className="flex flex-col items-stretch">
                  <div className="flex items-center">
                    <div
                      style={{
                        backgroundColor: '#45c58d',
                        clipPath: 'polygon(0 0, 100% 0, 82% 100%, 0 100%)',
                      }}
                      className="pl-1.5 pr-3 py-[1.5px]"
                    >
                      <span className="text-[7px] font-display font-extrabold tracking-wider text-[#ffffff] leading-none block">
                        INPUT
                      </span>
                    </div>
                  </div>
                  <div className="cutec-fader-ladder-green px-1 py-0.5 flex items-start justify-center gap-1">
                    <div className="flex-1 min-w-0 flex justify-center">
                      <LinearFader
                        label="RECORD LEVEL"
                        value={ch.recordLevel}
                        defaultValue={0.7}
                        compact
                        onChange={(val) => updateChannelExt(cIdx, { recordLevel: val })}
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`ch:${ch.channelNumber}:fader`, touched)
                        }
                      />
                    </div>
                    <ChannelInputLedMeter
                      channelNumber={ch.channelNumber}
                      initialMeter={telemetry.channelMeters[idx]?.input ?? IDLE_STAGE_METER}
                      subscribeLiveTelemetry={subscribeLiveTelemetry}
                      subscribeChannelInputSignal={subscribeChannelInputSignal}
                      fallbackSignalLevel={inputSignalLevels[idx] ?? 0}
                      sourceLabel={
                        ch.status === 'record'
                          ? ch.inputSource.toUpperCase()
                          : ch.status.toUpperCase()
                      }
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* CENTER SECTION: Cerulean Sky-Blue HEAD PHONE / MONITOR / MIXDOWN / MASTER Column */}
        <div
          data-testid="cutec-violet-master-section"
          className="cutec-violet-panel rounded-[2px] flex flex-col justify-between overflow-hidden"
        >
          {/* Sky-Blue Top Header Block */}
          <div
            style={{ backgroundColor: '#639ce6' }}
            className="px-2 py-1 flex flex-col items-center justify-center text-center leading-tight"
          >
            <span className="font-display font-extrabold text-[10.5px] tracking-[0.1em] text-[#ffffff]">
              HEAD PHONE
            </span>
            <span className="text-[7.5px] font-mono text-[#eef5ff]">
              MONITOR · MIXDOWN (−20 dBV)
            </span>
          </div>

          {/* Vertical Stack of Pushbuttons Framed in Cerulean Sky-Blue Side Rails */}
          <div className="mx-1 my-0.5 px-1.5 py-1 border-x-[3px] border-[#639ce6] flex flex-col gap-1">
            {/* MONITOR (MONO) vs MIXDOWN (ST) Selector */}
            <div
              role="group"
              aria-label="Modo de monitorización CUTEC MR402"
              className="grid grid-cols-2 gap-1"
            >
              {(['monitor', 'mixdown'] as const satisfies readonly CutecMr402MonitorMode[]).map(
                (m) => {
                  const active = extension.monitorMode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      data-testid={`cutec-monitor-mode-${m}`}
                      aria-pressed={active}
                      onClick={() =>
                        onUpdateExtension((prev) => ({ ...prev, monitorMode: m }))
                      }
                      style={
                        active
                          ? {
                              background:
                                'linear-gradient(180deg, #f0701c 0%, #c95816 100%)',
                              color: '#190a02',
                              borderColor: '#281103',
                            }
                          : {
                              background:
                                'linear-gradient(180deg, #ded8cc 0%, #aba498 100%)',
                              color: '#1e1b17',
                              borderColor: '#1f1c18',
                            }
                      }
                      className="py-[2px] px-1 text-[7.5px] font-mono font-bold rounded-[2px] border cursor-pointer whitespace-nowrap leading-tight"
                    >
                      {m === 'monitor' ? 'MONITOR (MONO)' : 'MIXDOWN (ST)'}
                    </button>
                  );
                }
              )}
            </div>

            {/* 4 Vertical Rectangular Tactile TRACK 1..4 Monitor Buttons (Exact Vertical Stack from Photo) */}
            <div className="flex flex-col gap-[3px]">
              {([0, 1, 2, 3] as const).map((tIdx) => {
                const enabled = extension.monitorTracks[tIdx];
                return (
                  <div key={tIdx} className="flex flex-col items-center gap-[1px]">
                    <button
                      type="button"
                      data-testid={`cutec-monitor-track-${tIdx + 1}`}
                      aria-pressed={enabled}
                      onClick={() =>
                        onUpdateExtension((prev) => {
                          const nextTracks = [...prev.monitorTracks] as [
                            boolean,
                            boolean,
                            boolean,
                            boolean,
                          ];
                          nextTracks[tIdx] = !nextTracks[tIdx];
                          return { ...prev, monitorTracks: nextTracks };
                        })
                      }
                      style={
                        enabled
                          ? {
                              background:
                                'linear-gradient(180deg, #e5dfd3 0%, #bdb5a7 100%)',
                              color: '#181512',
                              borderColor: '#171411',
                              boxShadow:
                                'inset 0 1px 2px rgba(0, 0, 0, 0.35), 0 0 0 1px #639ce6',
                            }
                          : {
                              background:
                                'linear-gradient(180deg, #625d56 0%, #44403b 100%)',
                              color: '#ebe6dc',
                              borderColor: '#1b1815',
                              boxShadow: '0 1.5px 0 #1b1815',
                            }
                      }
                      className="w-full py-[2px] px-2 rounded-[2px] border text-[8px] font-mono font-bold tracking-wider cursor-pointer flex items-center justify-between leading-tight"
                      title={`Incluir Pista ${tIdx + 1} en la escucha mono MONITOR`}
                    >
                      <span>TRACK {tIdx + 1}</span>
                      <span
                        aria-hidden="true"
                        style={{
                          backgroundColor: enabled
                            ? extension.monitorMode === 'monitor'
                              ? '#45c58d'
                              : '#639ce6'
                            : '#2b2824',
                        }}
                        className="w-2.5 h-[4px] rounded-full"
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* PHONES (8 Ω) Ivory Rotary Knob with Sky-Blue Corner Tab */}
          <div className="relative mx-1 py-0.5 border-t border-black/25 flex items-center justify-between gap-1 px-1">
            <span
              style={{ backgroundColor: '#639ce6', color: '#ffffff' }}
              className="self-start px-1.5 py-[1px] text-[6.5px] font-display font-extrabold tracking-wider uppercase leading-none rounded-br-[2px]"
            >
              PHONES
            </span>
            <RotaryKnob
              label="PHONES (8 Ω)"
              value={extension.phonesLevel}
              min={0}
              max={1}
              defaultValue={0.7}
              step={0.01}
              capColor="ivory"
              size="xs"
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={onSetPhonesLevel}
              onTouchChange={(touched) => onAutomationTouch?.('master:phonesLevel', touched)}
            />
          </div>

          {/* 2 FX Receive Slots (FX A & FX B) with Wet/Dry & Return Volume */}
          <div className="mx-1 px-1 py-[3px] rounded-[2px] bg-[#24211d]/75 border border-black/35 flex flex-col gap-1">
            {(
              [
                {
                  busId: 'fx-bus-1' as const,
                  retId: 'return-1' as const,
                  label: 'FX A',
                  testKey: 'fxa',
                  slots: masterFxASlots,
                  chainBypassed: masterFxABusChainBypassed,
                  ret: masterFxAReturn,
                },
                {
                  busId: 'fx-bus-2' as const,
                  retId: 'return-2' as const,
                  label: 'FX B',
                  testKey: 'fxb',
                  slots: masterFxBSlots,
                  chainBypassed: masterFxBBusChainBypassed,
                  ret: masterFxBReturn,
                },
              ] as const
            ).map((item) => {
              const nonBypass = item.slots.filter((s) => s.processorType !== 'bypass');
              const activeSlots = item.chainBypassed
                ? []
                : nonBypass.filter((s) => !s.bypassed);
              const primarySlot = activeSlots[0] ?? nonBypass[0] ?? item.slots[0] ?? null;
              const isBypassed = activeSlots.length === 0;
              const selectedType = primarySlot?.processorType ?? 'bypass';
              const desc = getProcessorDescriptor(selectedType);
              const mixSpec = desc.params.find((p) => p.key === 'mix');
              const mixVal = primarySlot
                ? Number(primarySlot.params.mix ?? mixSpec?.defaultValue ?? 1)
                : 1;
              const retObj: UniversalReturnChannelConfig = item.ret ?? {
                id: item.retId,
                label: `Retorno ${item.label}`,
                sourceBusId: item.busId,
                destinationNodeId: 'master-bus',
                channelFormat: 'stereo' as const,
                volume: 0,
                pan: 0,
                mute: false,
                solo: false,
                chainBypassed: false,
                insertSlotIds: [],
              };
              return (
                <div
                  key={item.busId}
                  data-testid={`cutec-master-${item.testKey}-card`}
                  className={`rounded-[2px] border border-black/40 bg-[#1a1815]/85 px-1 py-[2px] flex flex-col gap-[2px] ${
                    isBypassed ? 'opacity-80' : ''
                  }`}
                >
                  <div className="flex items-center gap-[2px] min-w-0">
                    <span className="text-[6.5px] font-display font-bold text-[#9bc5ff] shrink-0">
                      {item.label}
                    </span>
                    <select
                      aria-label={`Efecto estéreo Master ${item.label}`}
                      data-testid={`master-${item.testKey}-select`}
                      data-bypass={isBypassed ? 'true' : 'false'}
                      value={selectedType}
                      disabled={!onChangeMasterFxProcessor}
                      onChange={(e) =>
                        onChangeMasterFxProcessor?.(
                          item.busId,
                          e.target.value as UniversalProcessorType
                        )
                      }
                      className={`case-select ${
                        isBypassed ? 'case-select-bypass' : ''
                      } flex-1 min-w-0 h-[15px] px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight`}
                    >
                      <option value="bypass">Sin efecto (Bypass)</option>
                      {stereoGroups.map((group) => (
                        <optgroup key={group.key} label={group.label}>
                          {group.items.map((opt) => (
                            <option key={opt.type} value={opt.type}>
                              {opt.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {primarySlot && primarySlot.processorType !== 'bypass' && onEditMasterFx && (
                      <button
                        type="button"
                        data-testid={`master-${item.testKey}-edit-btn`}
                        onClick={() => onEditMasterFx(item.busId)}
                        title={`Editar ${desc.name} (${item.label}) y Wet/Dry`}
                        className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0"
                      >
                        Ed.
                      </button>
                    )}
                    {primarySlot && primarySlot.processorType !== 'bypass' && onToggleMasterFxBypass && (
                      <button
                        type="button"
                        data-testid={`master-${item.testKey}-bypass-btn`}
                        aria-pressed={!isBypassed}
                        onClick={() => onToggleMasterFxBypass(item.busId)}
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
                        } px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0`}
                      >
                        {isBypassed ? 'BYP' : 'ON'}
                      </button>
                    )}
                  </div>

                  {/* Return Gain & Mute */}
                  <div className="flex items-center gap-1 text-[6.5px] font-mono">
                    <span className="text-[#c2bbb0] shrink-0 leading-none">RTN</span>
                    <input
                      type="range"
                      aria-label={`Retorno estéreo Master ${item.label}`}
                      data-testid={`master-${item.testKey}-return-slider`}
                      min={0}
                      max={1.4}
                      step={0.02}
                      value={retObj.volume}
                      disabled={!onUpdateMasterFxReturn}
                      onChange={(e) =>
                        onUpdateMasterFxReturn?.(item.retId, {
                          volume: Number(e.target.value),
                        })
                      }
                      className="case-range flex-1 min-w-0 h-1 cursor-pointer"
                    />
                    <span
                      data-testid={`master-${item.testKey}-return-value`}
                      className="text-[#f0701c] font-bold w-7 text-right tabular-nums shrink-0 leading-none"
                    >
                      {Math.round(retObj.volume * 100)}%
                    </span>
                    <button
                      type="button"
                      data-testid={`master-${item.testKey}-return-mute`}
                      aria-label={`Silenciar retorno ${item.label}`}
                      aria-pressed={retObj.mute}
                      disabled={!onUpdateMasterFxReturn}
                      title={`Silenciar retorno ${item.label}`}
                      onClick={() =>
                        onUpdateMasterFxReturn?.(item.retId, { mute: !retObj.mute })
                      }
                      style={
                        retObj.mute
                          ? {
                              backgroundColor: 'var(--case-danger)',
                              color: 'var(--case-danger-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`${
                        retObj.mute ? 'border rounded-[2px]' : 'case-drawn-btn'
                      } px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                    >
                      M
                    </button>
                  </div>

                  {/* Inline Wet / Dry Control */}
                  <div className="flex items-center gap-1 text-[6.5px] font-mono">
                    <span
                      title="Control Wet/Dry del procesador de envío"
                      className="text-[#9bc5ff] shrink-0 leading-none"
                    >
                      WET
                    </span>
                    <input
                      type="range"
                      aria-label={`Wet Dry Master ${item.label}`}
                      data-testid={`master-${item.testKey}-wetdry-slider`}
                      min={mixSpec?.min ?? 0}
                      max={mixSpec?.max ?? 1}
                      step={mixSpec?.step ?? 0.02}
                      value={mixVal}
                      disabled={
                        !onUpdateSlotParams ||
                        !primarySlot ||
                        primarySlot.processorType === 'bypass' ||
                        !mixSpec
                      }
                      onChange={(e) => {
                        if (!primarySlot) return;
                        onUpdateSlotParams?.(primarySlot.id, {
                          mix: Number(e.target.value),
                        });
                      }}
                      className="case-range flex-1 min-w-0 h-1 cursor-pointer disabled:opacity-45"
                    />
                    <span
                      data-testid={`master-${item.testKey}-wetdry-value`}
                      className="text-[#f4efe4] font-bold w-7 text-right tabular-nums shrink-0 leading-none"
                    >
                      {Math.round(mixVal * 100)}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 2 Stereo & Mastering Insert Slots on Master L/R (M1, M2) */}
          <div
            data-testid="master-inserts-panel"
            className="mx-1 px-1 py-[3px] rounded-[2px] bg-[#24211d]/75 border border-black/35 flex flex-col gap-[3px]"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[6.5px] font-display font-bold tracking-wider text-[#9bc5ff] leading-none">
                MASTER INSERTS
              </span>
              {onToggleMasterChainBypass && (
                <button
                  type="button"
                  data-testid="master-chain-bypass-btn"
                  aria-pressed={!masterInsertChainBypassed}
                  onClick={onToggleMasterChainBypass}
                  style={
                    !masterInsertChainBypassed
                      ? {
                          backgroundColor: 'var(--case-ok)',
                          color: 'var(--case-ok-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : undefined
                  }
                  className={`${
                    masterInsertChainBypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                  } px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight`}
                >
                  {masterInsertChainBypassed ? 'BYP' : 'ON'}
                </button>
              )}
            </div>
            {(masterInsertSlots && masterInsertSlots.length > 0
              ? masterInsertSlots
              : FALLBACK_MASTER_INSERT_SLOTS
            )
              .slice(0, 2)
              .map((slot, sIdx) => {
                const hasProc = slot.processorType !== 'bypass';
                const isBypassed = !hasProc || slot.bypassed || masterInsertChainBypassed;
                const desc = getProcessorDescriptor(slot.processorType);
                return (
                  <div
                    key={slot.id}
                    data-testid={`master-slot-${sIdx}`}
                    className={`flex items-center gap-[2px] min-w-0 ${
                      isBypassed ? 'opacity-75' : ''
                    }`}
                  >
                    <span className="text-[6.5px] font-mono font-bold text-[#dfd9cd] shrink-0">
                      M{sIdx + 1}
                    </span>
                    <select
                      aria-label={`Slot Master ${sIdx + 1} Estéreo y Mastering`}
                      data-testid={`master-slot-${sIdx}-select`}
                      data-bypass={isBypassed ? 'true' : 'false'}
                      value={slot.processorType}
                      disabled={!onSelectMasterInsertProcessor}
                      onChange={(e) =>
                        onSelectMasterInsertProcessor?.(
                          slot.id,
                          e.target.value as UniversalProcessorType
                        )
                      }
                      className={`case-select ${
                        isBypassed ? 'case-select-bypass' : ''
                      } flex-1 min-w-0 h-[15px] px-1 py-0 text-[6.5px] font-mono cursor-pointer leading-tight`}
                    >
                      <option value="bypass">Sin efecto (Bypass)</option>
                      {masteringGroups.map((group) => (
                        <optgroup key={group.key} label={group.label}>
                          {group.items.map((opt) => (
                            <option key={opt.type} value={opt.type}>
                              {opt.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {hasProc && onEditMasterInsertSlot && (
                      <button
                        type="button"
                        data-testid={`master-slot-${sIdx}-edit-btn`}
                        onClick={() => onEditMasterInsertSlot(slot.id, sIdx)}
                        title={`Editar ${desc.name} (Master M${sIdx + 1}) y Wet/Dry`}
                        className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0"
                      >
                        Ed.
                      </button>
                    )}
                    {hasProc && onToggleMasterInsertBypass && (
                      <button
                        type="button"
                        data-testid={`master-slot-${sIdx}-bypass-btn`}
                        aria-pressed={!isBypassed}
                        onClick={() => onToggleMasterInsertBypass(slot.id)}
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
                        } px-1 py-0 text-[6px] font-mono font-bold cursor-pointer shrink-0`}
                      >
                        {isBypassed ? 'BYP' : 'ON'}
                      </button>
                    )}
                  </div>
                );
              })}
          </div>

          {/* Bounce HF Compensation Passive Readout */}
          <CutecLiveBounceIndicator
            bounceRoutingActive={bounceRoutingActive}
            initialActive={initialCutecTel.bounceHfCompensationActive}
            subscribeLiveTelemetry={subscribeLiveTelemetry}
          />

          {/* Sky-Blue Header Wedge + Stereo Ganged MASTER Fader + Stereo Master LED Meter */}
          <div className="flex flex-col items-stretch">
            <div
              style={{ backgroundColor: '#639ce6' }}
              className="px-1.5 py-[1.5px] flex items-center justify-between"
            >
              <span className="text-[7px] font-display font-extrabold tracking-wider text-[#ffffff] leading-none">
                OUTPUT MASTER
              </span>
            </div>
            <div className="cutec-fader-ladder-blue px-1.5 py-0.5 flex items-start justify-center gap-1.5">
              <div className="flex-1 min-w-0 flex justify-center">
                <LinearFader
                  label="MASTER"
                  value={extension.masterFader}
                  defaultValue={0.75}
                  variant="master"
                  compact
                  onChange={onSetMasterFader}
                  onTouchChange={(touched) => onAutomationTouch?.('master:fader', touched)}
                />
              </div>
              <MasterOutputLedMeter
                initialMeters={telemetry.masterMeters}
                initialPreFaderMeters={telemetry.masterPreFaderMeters}
                subscribeLiveTelemetry={subscribeLiveTelemetry}
              />
            </div>
          </div>
        </div>

        {/* RIGHT SECTION: Mint-Framed Transport & Cassette Deck with Bronze Cassette Door */}
        <div className="cutec-deck-plate rounded-[2px] p-1.5 flex flex-col justify-between gap-1.5">
          {/* Top Quadrant: Left PITCH ±10% Orange Knob + Right MEM STOP, POWER, 3-Digit COUNTER & RESET */}
          <div className="grid grid-cols-[auto_1fr] items-center gap-3 px-1">
            <div className="flex flex-col items-center gap-0.5">
              <RotaryKnob
                label="PITCH ±10%"
                value={liveTransportMeta.pitchFraction * 100}
                min={-10}
                max={10}
                defaultValue={0}
                step={0.5}
                capColor="amber"
                size="sm"
                centerDetent
                formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`}
                onChange={(pct) => onSetPitch(pct / 100)}
              />
              <div className="flex items-center gap-1 text-[7.5px] font-mono text-[#e5dfd3]">
                <span>{(3.75 * (1 + liveTransportMeta.pitchFraction)).toFixed(2)} ips</span>
                <button
                  type="button"
                  onClick={() => onSetPitch(0)}
                  className="px-1 py-0 rounded-[2px] border border-black/45 bg-[#3d3833] text-[#f4efe4] text-[7px] cursor-pointer"
                >
                  0%
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 items-stretch">
              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col items-center gap-0.5">
                  <span className="text-[7px] font-mono font-bold tracking-wider text-[#f4efe4] leading-none">
                    MEMORY STOP
                  </span>
                  <button
                    type="button"
                    data-testid="cutec-memory-stop-btn"
                    aria-pressed={extension.memoryStopEnabled}
                    onClick={() =>
                      onUpdateExtension((prev) => ({
                        ...prev,
                        memoryStopEnabled: !prev.memoryStopEnabled,
                      }))
                    }
                    style={
                      extension.memoryStopEnabled
                        ? {
                            background:
                              'linear-gradient(180deg, #f0701c 0%, #c95816 100%)',
                            color: '#190a02',
                            borderColor: '#2a1204',
                          }
                        : {
                            background:
                              'linear-gradient(180deg, #ded8cc 0%, #aba498 100%)',
                            color: '#1c1916',
                            borderColor: '#1f1c18',
                          }
                    }
                    className="w-full py-[2px] px-1.5 rounded-[2px] border text-[8px] font-mono font-bold cursor-pointer whitespace-nowrap leading-tight"
                    title="Detener FF/REW automáticamente al cruzar 000"
                  >
                    <CutecLiveMemStopLabel
                      initialTriggered={initialCutecTel.memoryStopTriggered}
                      subscribeLiveTelemetry={subscribeLiveTelemetry}
                    />
                  </button>
                </div>

                <div className="flex flex-col items-center gap-0.5">
                  <span className="text-[7px] font-mono font-bold tracking-wider text-[#f4efe4] leading-none">
                    POWER
                  </span>
                  <button
                    type="button"
                    data-testid="cutec-power-switch"
                    aria-pressed={extension.powerOn}
                    onClick={() =>
                      onUpdateExtension((prev) => ({
                        ...prev,
                        powerOn: !prev.powerOn,
                        remotePunchActive: !prev.powerOn ? prev.remotePunchActive : false,
                      }))
                    }
                    style={
                      extension.powerOn
                        ? {
                            background:
                              'linear-gradient(180deg, #45c58d 0%, #2a9b6a 100%)',
                            color: '#061f14',
                            borderColor: '#103523',
                          }
                        : {
                            background:
                              'linear-gradient(180deg, #45403a 0%, #2f2b27 100%)',
                            color: '#d2cbc0',
                            borderColor: '#171512',
                          }
                    }
                    className="w-full py-[2px] px-1.5 rounded-[2px] border text-[8px] font-mono font-bold cursor-pointer whitespace-nowrap leading-tight"
                  >
                    {extension.powerOn ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-center gap-2">
                <div className="flex flex-col items-center gap-0.5">
                  <span className="text-[6.5px] font-mono tracking-wider text-[#dfd9cd] leading-none">
                    COUNTER
                  </span>
                  <div
                    data-testid="cutec-tape-counter"
                    style={{ backgroundColor: '#100f0e', borderColor: '#292521' }}
                    className="px-2 py-0.5 rounded-[2px] border font-mono text-[12px] font-bold tracking-[0.2em] tabular-nums text-[#f4efe4] leading-none"
                  >
                    <CutecLiveCounterLeaf
                      initialDigits={initialCutecTel.mechanicalCounterDigits}
                      initialPositionMeters={transport.positionMeters}
                      initialZeroReferenceMeters={transport.zeroReferenceMeters}
                      subscribeLiveTelemetry={subscribeLiveTelemetry}
                    />
                  </div>
                </div>
                <div className="flex flex-col items-center gap-0.5">
                  <span className="text-[6.5px] font-mono tracking-wider text-[#dfd9cd] leading-none">
                    RESET
                  </span>
                  <button
                    type="button"
                    data-testid="cutec-counter-reset-btn"
                    onClick={onResetCounter}
                    style={{
                      background:
                        'radial-gradient(circle at 35% 30%, #4e4943 0%, #1c1a17 100%)',
                      borderColor: '#0f0e0c',
                    }}
                    className="px-2 py-0.5 rounded-full border text-[7.5px] font-mono font-bold text-[#f4efe4] cursor-pointer whitespace-nowrap leading-tight"
                    title="Poner contador mecánico en 000"
                  >
                    000
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Iconic Bronze-Anodized Cassette Door with Silver Side Rivets & Tape Guide Scale */}
          <div
            data-testid="cutec-cassette-bay"
            className="cutec-bronze-door rounded-[3px] p-1.5 flex flex-col gap-1 relative"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[8.5px] font-mono text-[#f7eee2] truncate">
                {extension.cassetteInserted
                  ? `${activeProfile.shortName} · ${cassette.lengthCode} · Type II (70 µs)`
                  : 'COMPUERTA ABIERTA'}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={onOpenCassetteDialog}
                  className="px-1.5 py-[1px] rounded-[2px] border border-black/50 bg-[#3a2d21] hover:bg-[#4a3a2b] text-[#f7eee2] text-[8px] font-mono cursor-pointer whitespace-nowrap"
                >
                  Cassettes
                </button>
                <button
                  type="button"
                  data-testid="cutec-eject-btn"
                  aria-pressed={!extension.cassetteInserted}
                  onClick={onEjectCassette}
                  style={
                    !extension.cassetteInserted
                      ? { backgroundColor: '#f0701c', color: '#190a02' }
                      : { backgroundColor: '#ded6c8', color: '#1e1914' }
                  }
                  className="px-1.5 py-[1px] rounded-[2px] border border-black/55 text-[8px] font-mono font-bold cursor-pointer whitespace-nowrap"
                >
                  {extension.cassetteInserted ? 'EJECT' : 'INSERTAR'}
                </button>
              </div>
            </div>

            {/* Door Window Row with Left & Right Brushed Silver Latches */}
            <div className="grid grid-cols-[14px_1fr_14px] items-center gap-1">
              <div
                aria-hidden="true"
                style={{
                  background:
                    'radial-gradient(circle at 35% 30%, #f5f2eb 0%, #aba498 68%, #6d665b 100%)',
                  borderColor: '#2d2319',
                  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.5)',
                }}
                className="w-[12px] h-[12px] rounded-full border mx-auto"
              />

              {extension.cassetteInserted ? (
                <CutecLiveCassetteSvg
                  cassetteLabel={cassette.shellState.label}
                  cassetteLengthCode={cassette.lengthCode}
                  powerOn={extension.powerOn}
                  cassetteInserted={extension.cassetteInserted}
                  initialReelGeometry={reelGeometry}
                  subscribeLiveTelemetry={subscribeLiveTelemetry}
                />
              ) : (
                <div className="h-[92px] rounded-[2px] border border-dashed border-[#4e3b2a] bg-[#161310] flex items-center justify-center text-[9.5px] font-mono text-[#d8cec0] text-center px-2">
                  Compartimento abierto · Clic en INSERTAR
                </div>
              )}

              <div
                aria-hidden="true"
                style={{
                  background:
                    'radial-gradient(circle at 35% 30%, #f5f2eb 0%, #aba498 68%, #6d665b 100%)',
                  borderColor: '#2d2319',
                  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.5)',
                }}
                className="w-[12px] h-[12px] rounded-full border mx-auto"
              />
            </div>

            {/* White Silkscreen Tape-Guide Scale Graphic along Bottom of Bronze Door */}
            <div aria-hidden="true" className="flex items-center justify-center gap-1 pt-0.5 opacity-80">
              <div className="h-[1px] flex-1 bg-[#f4ead9]/45" />
              <div className="flex items-end gap-[3px]">
                {[4, 6, 4, 8, 4, 6, 4, 9, 4, 6, 4, 8, 4, 6, 4].map((h, i) => (
                  <span
                    key={i}
                    style={{ height: h }}
                    className="w-[1px] bg-[#f4ead9]/85 block"
                  />
                ))}
              </div>
              <div className="h-[1px] flex-1 bg-[#f4ead9]/45" />
            </div>
          </div>

          {/* Relocated Compact Tape Timeline inside Right Deck Plate */}
          <div data-testid="cutec-compact-timeline" className="min-w-0">
            <TapeTimelinePanel
              cassette={cassette}
              transport={transport}
              subscribeLiveTelemetry={subscribeLiveTelemetry}
              tracks={tracks}
              signalActivity={signalActivity}
              loop={loop}
              loopError={loopError}
              nominalSpeedMetersPerSec={0.09525}
              counterDigits={3}
              onSeekMeters={onSeekMeters}
              onSetLoopIn={onSetLoopIn}
              onSetLoopOut={onSetLoopOut}
              onClearLoop={onClearLoop}
              onToggleLoop={onToggleLoop}
              variant="clarion"
            />
          </div>

          {/* Bottom Deck: REMOTE FOOTSWITCH + 7 Tall Brushed-Silver Mechanical Lever Transport Keys */}
          <div className="flex flex-col gap-1">
            <button
              type="button"
              data-testid="cutec-remote-footswitch"
              aria-pressed={extension.remotePunchActive}
              onClick={onToggleRemotePunch}
              style={
                extension.remotePunchActive
                  ? {
                      backgroundColor: '#d93829',
                      color: '#fff7f5',
                      borderColor: '#45120d',
                    }
                  : {
                      backgroundColor: '#36322d',
                      color: '#f4efe4',
                      borderColor: '#191714',
                    }
              }
              className="w-full py-[2.5px] px-2 rounded-[2px] border text-[8.5px] font-mono font-bold cursor-pointer whitespace-nowrap"
              title="Pedal REMOTE Punch-In/Out (activo únicamente durante PLAY con al menos 1 pista en RECORD)"
            >
              REMOTE FOOTSWITCH: {extension.remotePunchActive ? 'PUNCH IN ACTIVO' : 'PUNCH IN/OUT'}
            </button>

            <div className="px-1.5 py-1 rounded-[2px] border border-black/35 bg-[#534e47]/55 relative">
              <div className="grid grid-cols-7 gap-1 items-end">
                {/* 1. REC */}
                <div className="flex flex-col items-center gap-[2px]">
                  <span className="text-[7px] font-display font-bold text-[#f6f3eb] leading-none">
                    REC
                  </span>
                  <div className="w-full bg-[#151311] p-[2px] rounded-[2px]">
                    <button
                      type="button"
                      data-testid="cutec-transport-rec-only-btn"
                      aria-pressed={isRecActive}
                      onClick={onPressRecordOnly}
                      className={`cutec-transport-key w-full h-[36px] flex flex-col items-center justify-start pt-1 cursor-pointer ${
                        isRecActive ? 'cutec-transport-key-pressed' : ''
                      }`}
                      title="Tecla REC (requiere pulsación simultánea con PLAY: usá PLAY+REC)"
                    >
                      <CutecLiveRecLedDot
                        isRecActive={isRecActive}
                        initialFlash={initialCutecTel.recordInterlockFlash}
                        subscribeLiveTelemetry={subscribeLiveTelemetry}
                      />
                    </button>
                  </div>
                </div>

                {/* 2. PLAY+REC */}
                <div className="flex flex-col items-center gap-[2px]">
                  <span className="text-[6.5px] font-display font-extrabold text-[#f8c196] leading-none whitespace-nowrap">
                    PLAY+REC
                  </span>
                  <div className="w-full bg-[#151311] p-[2px] rounded-[2px]">
                    <button
                      type="button"
                      data-testid="cutec-transport-play-rec-btn"
                      aria-pressed={isRecActive}
                      disabled={!extension.powerOn || !extension.cassetteInserted || !routingCheck.valid}
                      onClick={onPressPlayAndRecord}
                      className={`cutec-transport-key w-full h-[36px] flex flex-col items-center justify-start pt-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isRecActive ? 'cutec-transport-key-pressed' : ''
                      }`}
                      title="Pulsar PLAY + REC simultáneamente para iniciar grabación (1–4 pistas)"
                    >
                      <span
                        style={{
                          backgroundColor: isRecActive ? '#ef3324' : '#c95816',
                          boxShadow: isRecActive ? '0 0 6px #ef3324' : undefined,
                        }}
                        className="w-2.5 h-[4px] rounded-full"
                      />
                    </button>
                  </div>
                </div>

                {/* 3. PLAY */}
                <div className="flex flex-col items-center gap-[2px]">
                  <span className="text-[7px] font-display font-bold text-[#f6f3eb] leading-none">
                    PLAY
                  </span>
                  <div className="w-full bg-[#151311] p-[2px] rounded-[2px]">
                    <button
                      type="button"
                      data-testid="transport-play-btn"
                      aria-pressed={isPlayActive}
                      disabled={!extension.powerOn || !extension.cassetteInserted}
                      onClick={onPlay}
                      className={`cutec-transport-key w-full h-[36px] flex flex-col items-center justify-start pt-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isPlayActive ? 'cutec-transport-key-pressed' : ''
                      }`}
                    >
                      <span
                        style={{
                          backgroundColor: isPlayActive ? '#45c58d' : '#26684b',
                          boxShadow: isPlayActive ? '0 0 6px #45c58d' : undefined,
                        }}
                        className="w-2.5 h-[4px] rounded-full"
                      />
                    </button>
                  </div>
                </div>

                {/* 4. PAUSE */}
                <div className="flex flex-col items-center gap-[2px]">
                  <span className="text-[7px] font-display font-bold text-[#f6f3eb] leading-none">
                    PAUSE
                  </span>
                  <div className="w-full bg-[#151311] p-[2px] rounded-[2px]">
                    <button
                      type="button"
                      data-testid="transport-pause-btn"
                      aria-pressed={isPauseActive}
                      disabled={!extension.powerOn || !extension.cassetteInserted}
                      onClick={onPause}
                      className={`cutec-transport-key w-full h-[36px] flex flex-col items-center justify-start pt-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isPauseActive ? 'cutec-transport-key-pressed' : ''
                      }`}
                      title="PAUSE (activo en PLAY/RECORD; inoperante en REW/FF según hardware original)"
                    >
                      <span
                        style={{
                          backgroundColor: isPauseActive ? '#45c58d' : '#2f4b3e',
                          boxShadow: isPauseActive ? '0 0 6px #45c58d' : undefined,
                        }}
                        className="w-2.5 h-[4px] rounded-full"
                      />
                    </button>
                  </div>
                </div>

                {/* 5. REW */}
                <div className="flex flex-col items-center gap-[2px]">
                  <span className="text-[7px] font-display font-bold text-[#f6f3eb] leading-none">
                    REW
                  </span>
                  <div className="w-full bg-[#151311] p-[2px] rounded-[2px]">
                    <button
                      type="button"
                      data-testid="transport-rew-btn"
                      aria-pressed={isRewActive}
                      disabled={!extension.powerOn || !extension.cassetteInserted}
                      onClick={onRewind}
                      className={`cutec-transport-key w-full h-[36px] flex flex-col items-center justify-start pt-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isRewActive ? 'cutec-transport-key-pressed' : ''
                      }`}
                    >
                      <span
                        style={{ backgroundColor: isRewActive ? '#f0701c' : '#433e37' }}
                        className="w-2.5 h-[4px] rounded-full"
                      />
                    </button>
                  </div>
                </div>

                {/* 6. FF */}
                <div className="flex flex-col items-center gap-[2px]">
                  <span className="text-[7px] font-display font-bold text-[#f6f3eb] leading-none">
                    FF
                  </span>
                  <div className="w-full bg-[#151311] p-[2px] rounded-[2px]">
                    <button
                      type="button"
                      data-testid="transport-ff-btn"
                      aria-pressed={isFfActive}
                      disabled={!extension.powerOn || !extension.cassetteInserted}
                      onClick={onFastForward}
                      className={`cutec-transport-key w-full h-[36px] flex flex-col items-center justify-start pt-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isFfActive ? 'cutec-transport-key-pressed' : ''
                      }`}
                    >
                      <span
                        style={{ backgroundColor: isFfActive ? '#f0701c' : '#433e37' }}
                        className="w-2.5 h-[4px] rounded-full"
                      />
                    </button>
                  </div>
                </div>

                {/* 7. STOP */}
                <div className="flex flex-col items-center gap-[2px]">
                  <span className="text-[7px] font-display font-bold text-[#f6f3eb] leading-none">
                    STOP
                  </span>
                  <div className="w-full bg-[#151311] p-[2px] rounded-[2px]">
                    <button
                      type="button"
                      data-testid="transport-stop-btn"
                      aria-pressed={isStopActive}
                      disabled={!extension.powerOn}
                      onClick={onStop}
                      className={`cutec-transport-key w-full h-[36px] flex flex-col items-center justify-start pt-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isStopActive ? 'cutec-transport-key-pressed' : ''
                      }`}
                    >
                      <span
                        style={{ backgroundColor: isStopActive ? '#e8e2d5' : '#433e37' }}
                        className="w-2.5 h-[4px] rounded-full"
                      />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Rear Panel RCA Connector Bay (LINE IN 1-4, LINE OUT 1-4, 2x Parallel MIXDOWN OUT, REMOTE) */}
      <div className="px-1.5 pb-1">
        <CutecLiveRearRcaBay
          initialLineOutLevels={initialCutecTel.lineOutLevels}
          initialMixdownOutLevels={initialCutecTel.mixdownOutLevels}
          remotePunchActive={extension.remotePunchActive}
          subscribeLiveTelemetry={subscribeLiveTelemetry}
        />
      </div>
    </div>
  );
});
