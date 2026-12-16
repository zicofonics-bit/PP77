import React, { useEffect, useRef, useState } from 'react';
import { CassetteState } from '../../cassette/Cassette';
import {
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  TrackSignalActivityTuple,
} from '../../cassette/TapeActivity';
import { ReelGeometry } from '../../cassette/TapePosition';
import {
  SELECTABLE_TAPE_FORMULATIONS,
  TAPE_PROFILES,
  TapeFormulationId,
} from '../../dsp/tape/TapeProfiles';
import type { TapeCompatibilityAnalysis } from '../../cassette/TapeCompatibility';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { LoopRangeState, TransportSnapshot } from '../../session/Session';
import { TrackState } from '../../session/Track';
import { RotaryKnob } from '../controls/RotaryKnob';
import { TapeTimelinePanel } from '../transport/TapeTimelinePanel';

interface CassetteBay244Props {
  cassette: CassetteState;
  transport: TransportSnapshot;
  reelGeometry: ReelGeometry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  tracks: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  hardwareConfig?: PortastudioHardwareConfig;
  compatibility?: TapeCompatibilityAnalysis;
  experimentalLabEnabled?: boolean;
  onOpenCompatibilityLab?: () => void;
  onDuplicatePermanentReference?: () => void;
  onResetCounter: () => void;
  onZeroReturn: () => void;
  onChangePitch: (pitchFraction: number) => void;
  onTogglePitchEnabled?: (enabled: boolean) => void;
  onChangeTapeSpeed?: (ips: 1.875 | 3.75) => void;
  onChangeFormulation: (formulationId: TapeFormulationId) => void;
  onSeekMeters: (targetMeters: number) => void;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
}

const HUB_TEETH_DEGREES = [0, 60, 120, 180, 240, 300] as const;

function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function mapBay244PackR(rMeters: number): number {
  return 19 + Math.max(0, Math.min(1, (rMeters - 0.011) / 0.014)) * 19;
}

const CassetteWellLiveVisual: React.FC<{
  cassette: CassetteState;
  initialPositionMeters: number;
  initialReelGeometry: ReelGeometry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  isFostex250: boolean;
  hardwareConfig: PortastudioHardwareConfig;
  activeProfile: (typeof TAPE_PROFILES)[keyof typeof TAPE_PROFILES];
}> = React.memo(
  ({
    cassette,
    initialPositionMeters,
    initialReelGeometry,
    subscribeLiveTelemetry,
    isFostex250,
    hardwareConfig,
    activeProfile,
  }) => {
    const leftSpoolRef = useRef<SVGGElement>(null);
    const rightSpoolRef = useRef<SVGGElement>(null);
    const supplyPackRef = useRef<SVGCircleElement>(null);
    const takeUpPackRef = useRef<SVGCircleElement>(null);
    const progressLineRef = useRef<SVGLineElement>(null);
    const angleLRef = useRef(0);
    const angleRRef = useRef(0);

    const totalTapeMeters = Math.max(1, cassette.totalLengthMeters);
    const initialProgressX2 =
      100 + Math.max(0, Math.min(100, (initialPositionMeters / totalTapeMeters) * 100)) * 0.8;
    const lastDomValuesRef = useRef({
      supplyR: mapBay244PackR(initialReelGeometry.supplyRadiusMeters),
      takeUpR: mapBay244PackR(initialReelGeometry.takeUpRadiusMeters),
      progressX2: initialProgressX2,
    });
    const velocitiesRef = useRef({
      velL: initialReelGeometry.supplyAngularVelocityRadPerSec,
      velR: initialReelGeometry.takeUpAngularVelocityRadPerSec,
    });

    const [isSpinning, setIsSpinning] = useState(
      () =>
        Math.abs(initialReelGeometry.supplyAngularVelocityRadPerSec) > 1e-4 ||
        Math.abs(initialReelGeometry.takeUpAngularVelocityRadPerSec) > 1e-4
    );
    const isSpinningRef = useRef(isSpinning);
    isSpinningRef.current = isSpinning;

    const applyLiveVisuals = React.useCallback(
      (posMeters: number, reel: ReelGeometry) => {
        velocitiesRef.current.velL = reel.supplyAngularVelocityRadPerSec;
        velocitiesRef.current.velR = reel.takeUpAngularVelocityRadPerSec;
        const nextSpinning =
          Math.abs(reel.supplyAngularVelocityRadPerSec) > 1e-4 ||
          Math.abs(reel.takeUpAngularVelocityRadPerSec) > 1e-4;
        if (isSpinningRef.current !== nextSpinning) {
          isSpinningRef.current = nextSpinning;
          setIsSpinning(nextSpinning);
        }

        const nextSupplyR = mapBay244PackR(reel.supplyRadiusMeters);
        if (Math.abs(nextSupplyR - lastDomValuesRef.current.supplyR) >= 0.05) {
          lastDomValuesRef.current.supplyR = nextSupplyR;
          supplyPackRef.current?.setAttribute('r', nextSupplyR.toFixed(2));
        }

        const nextTakeUpR = mapBay244PackR(reel.takeUpRadiusMeters);
        if (Math.abs(nextTakeUpR - lastDomValuesRef.current.takeUpR) >= 0.05) {
          lastDomValuesRef.current.takeUpR = nextTakeUpR;
          takeUpPackRef.current?.setAttribute('r', nextTakeUpR.toFixed(2));
        }

        const pct = Math.max(0, Math.min(100, (posMeters / totalTapeMeters) * 100));
        const nextX2 = 100 + pct * 0.8;
        if (Math.abs(nextX2 - lastDomValuesRef.current.progressX2) >= 0.05) {
          lastDomValuesRef.current.progressX2 = nextX2;
          progressLineRef.current?.setAttribute('x2', nextX2.toFixed(2));
        }
      },
      [totalTapeMeters]
    );

    useEffect(() => {
      applyLiveVisuals(initialPositionMeters, initialReelGeometry);
    }, [initialPositionMeters, initialReelGeometry, applyLiveVisuals]);

    useEffect(() => {
      if (!subscribeLiveTelemetry) return;
      return subscribeLiveTelemetry((live) => {
        applyLiveVisuals(live.transport.positionMeters, live.reelGeometry);
      });
    }, [subscribeLiveTelemetry, applyLiveVisuals]);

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
        const { velL: vL, velR: vR } = velocitiesRef.current;

        angleLRef.current = (angleLRef.current - vL * dt * radToDeg) % 360;
        angleRRef.current = (angleRRef.current - vR * dt * radToDeg) % 360;

        if (leftSpoolRef.current) {
          leftSpoolRef.current.setAttribute(
            'transform',
            `rotate(${angleLRef.current.toFixed(1)} 72 64)`
          );
        }
        if (rightSpoolRef.current) {
          rightSpoolRef.current.setAttribute(
            'transform',
            `rotate(${angleRRef.current.toFixed(1)} 208 64)`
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

    return (
      <div
        style={{ contain: 'layout style paint' }}
        className="flex-1 flex items-center justify-center relative"
      >
        <svg
          viewBox="0 0 280 128"
          className="w-full max-w-[196px] h-auto"
          aria-label={`Cassette ${hardwareConfig.identity.shortName}`}
        >
          <rect
            x="8"
            y="8"
            width="264"
            height="112"
            rx="6"
            fill="var(--case-cassette-shell)"
            stroke="var(--case-border)"
            strokeWidth="2.2"
          />
          <rect
            x="22"
            y="18"
            width="236"
            height="68"
            rx="3"
            fill="var(--case-cassette-label)"
            stroke="var(--case-border)"
            strokeWidth="1.2"
          />
          <rect
            x="22"
            y="18"
            width="236"
            height="14"
            rx="2"
            fill={activeProfile.labelAccent}
          />
          <text
            x="30"
            y="28"
            fontSize="8"
            fontWeight="700"
            fontFamily="Chakra Petch, sans-serif"
            fill="#ffffff"
          >
            {`${activeProfile.shortName.toUpperCase()} · TYPE ${activeProfile.tapeType} ${activeProfile.tapeEqMicroseconds}µs`}
          </text>
          <text
            x="250"
            y="28"
            textAnchor="end"
            fontSize="8"
            fontWeight="700"
            fontFamily="JetBrains Mono, monospace"
            fill="#ffffff"
          >
            {cassette.lengthCode}
          </text>

          <rect
            x="44"
            y="38"
            width="192"
            height="44"
            rx="4"
            fill="var(--case-well)"
            stroke="var(--case-border)"
            strokeWidth="1.4"
          />
          <circle
            ref={supplyPackRef}
            cx="72"
            cy="64"
            r={lastDomValuesRef.current.supplyR}
            fill="#1f1714"
            stroke="var(--case-border-muted)"
            strokeWidth="1"
          />
          <circle
            ref={takeUpPackRef}
            cx="208"
            cy="64"
            r={lastDomValuesRef.current.takeUpR}
            fill="#1f1714"
            stroke="var(--case-border-muted)"
            strokeWidth="1"
          />

          <g ref={leftSpoolRef} transform="rotate(0 72 64)">
            <circle cx="72" cy="64" r="14" fill="var(--case-cassette-label)" stroke="var(--case-border)" strokeWidth="1.6" />
            <circle cx="72" cy="64" r="7" fill="var(--case-well)" />
            {HUB_TEETH_DEGREES.map((deg) => (
              <rect
                key={deg}
                x="70.5"
                y="51"
                width="3"
                height="5"
                fill="var(--case-border)"
                transform={`rotate(${deg} 72 64)`}
              />
            ))}
          </g>

          <g ref={rightSpoolRef} transform="rotate(0 208 64)">
            <circle cx="208" cy="64" r="14" fill="var(--case-cassette-label)" stroke="var(--case-border)" strokeWidth="1.6" />
            <circle cx="208" cy="64" r="7" fill="var(--case-well)" />
            {HUB_TEETH_DEGREES.map((deg) => (
              <rect
                key={deg}
                x="206.5"
                y="51"
                width="3"
                height="5"
                fill="var(--case-border)"
                transform={`rotate(${deg} 208 64)`}
              />
            ))}
          </g>

          <rect x="96" y="54" width="88" height="20" rx="2" fill="var(--case-well)" stroke="var(--case-border)" strokeWidth="1.2" />
          <line x1="100" y1="64" x2="180" y2="64" stroke="var(--case-well-muted)" strokeWidth="2" />
          <line
            ref={progressLineRef}
            x1="100"
            y1="64"
            x2={lastDomValuesRef.current.progressX2}
            y2="64"
            stroke="var(--case-accent)"
            strokeWidth="2.5"
          />

          <path
            d="M 46 120 L 58 94 L 222 94 L 234 120 Z"
            fill="var(--case-cassette-shell)"
            stroke="var(--case-border)"
            strokeWidth="1.4"
          />
          <circle cx="70" cy="108" r="4" fill="var(--case-well)" />
          <circle cx="210" cy="108" r="4" fill="var(--case-well)" />
          <circle cx="140" cy="107" r="3" fill="var(--case-accent-2)" />
          {isFostex250 && (
            <g pointerEvents="none">
              <rect
                x="12"
                y="10"
                width="256"
                height="108"
                rx="4"
                fill="rgba(16, 18, 22, 0.24)"
                stroke="rgba(255, 255, 255, 0.22)"
                strokeWidth="1"
              />
              <line x1="22" y1="14" x2="258" y2="14" stroke="rgba(255, 255, 255, 0.16)" strokeWidth="1" />
              <text
                x="140"
                y="116"
                textAnchor="middle"
                fontSize="5.6"
                fontWeight="700"
                fontFamily="Chakra Petch, sans-serif"
                letterSpacing="0.8"
                fill="rgba(255, 255, 255, 0.72)"
              >
                SINGLE DIRECTION · HIGH SPEED 3¾ ips · 70µs
              </text>
            </g>
          )}
        </svg>
      </div>
    );
  }
);

const CassetteCounter244Leaf: React.FC<{
  initialPositionMeters: number;
  initialZeroReferenceMeters: number;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  nominalSpeedMetersPerSec: number;
  counterDigits: number;
  isFostex250: boolean;
}> = React.memo(
  ({
    initialPositionMeters,
    initialZeroReferenceMeters,
    subscribeLiveTelemetry,
    nominalSpeedMetersPerSec,
    counterDigits,
    isFostex250,
  }) => {
    const [pos, setPos] = useState({
      positionMeters: initialPositionMeters,
      zeroReferenceMeters: initialZeroReferenceMeters,
    });
    const posRef = useRef(pos);
    posRef.current = pos;

    useEffect(() => {
      const prev = posRef.current;
      if (
        prev.positionMeters === initialPositionMeters &&
        prev.zeroReferenceMeters === initialZeroReferenceMeters
      ) {
        return;
      }
      const next = {
        positionMeters: initialPositionMeters,
        zeroReferenceMeters: initialZeroReferenceMeters,
      };
      posRef.current = next;
      setPos(next);
    }, [initialPositionMeters, initialZeroReferenceMeters]);

    useEffect(() => {
      if (!subscribeLiveTelemetry) return;
      return subscribeLiveTelemetry((live) => {
        const p = live.transport.positionMeters;
        const z = live.transport.zeroReferenceMeters;
        const prev = posRef.current;
        if (prev.positionMeters === p && prev.zeroReferenceMeters === z) {
          return;
        }
        const next = { positionMeters: p, zeroReferenceMeters: z };
        posRef.current = next;
        setPos(next);
      });
    }, [subscribeLiveTelemetry]);

    const counterModulus = counterDigits === 4 ? 10000 : 1000;
    const relMeters = pos.positionMeters - pos.zeroReferenceMeters;
    const rawCounts = Math.round((relMeters / Math.max(0.001, nominalSpeedMetersPerSec)) * 2.5);
    const absCounts = Math.abs(rawCounts) % counterModulus;
    const counterText = `${rawCounts < 0 ? '-' : ''}${String(absCounts).padStart(counterDigits, '0')}`;
    const elapsedSeconds = pos.positionMeters / Math.max(0.001, nominalSpeedMetersPerSec);

    return (
      <div
        aria-label="Contador de cinta"
        className={`case-well hardware-well px-2 py-[1px] flex items-baseline gap-1.5 ${
          isFostex250 ? 'fostex-led-counter rounded-[3px]' : ''
        }`}
      >
        <span
          style={isFostex250 ? undefined : { color: 'var(--case-accent)' }}
          className={`font-mono tabular-nums text-sm font-bold tracking-[0.12em] leading-none ${
            isFostex250 ? 'fostex-led-digits' : ''
          }`}
        >
          {counterText}
        </span>
        <span
          style={{ color: 'var(--case-well-muted)' }}
          className="font-mono tabular-nums text-[9.5px] leading-none"
        >
          {formatMmSs(elapsedSeconds)}
        </span>
      </div>
    );
  }
);

export const CassetteBay244: React.FC<CassetteBay244Props> = React.memo(({
  cassette,
  transport,
  reelGeometry,
  subscribeLiveTelemetry,
  tracks,
  signalActivity = EMPTY_TRACK_SIGNAL_ACTIVITY,
  loop = { enabled: false, inMeters: null, outMeters: null },
  loopError = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  compatibility,
  experimentalLabEnabled = false,
  onOpenCompatibilityLab,
  onDuplicatePermanentReference,
  onResetCounter,
  onZeroReturn,
  onChangePitch,
  onTogglePitchEnabled,
  onChangeTapeSpeed,
  onChangeFormulation,
  onSeekMeters,
  onSetLoopIn,
  onSetLoopOut,
  onClearLoop,
}) => {
  const [liveTransportMeta, setLiveTransportMeta] = useState<{
    state: TransportSnapshot['state'];
    pitchFraction: number;
    tapeSpeedIps: TransportSnapshot['tapeSpeedIps'];
    pitchEnabled: TransportSnapshot['pitchEnabled'];
  }>(() => ({
    state: transport.state,
    pitchFraction: transport.pitchFraction,
    tapeSpeedIps: transport.tapeSpeedIps,
    pitchEnabled: transport.pitchEnabled,
  }));
  const liveTransportMetaRef = useRef(liveTransportMeta);
  liveTransportMetaRef.current = liveTransportMeta;

  useEffect(() => {
    const prev = liveTransportMetaRef.current;
    if (
      prev.state === transport.state &&
      prev.pitchFraction === transport.pitchFraction &&
      prev.tapeSpeedIps === transport.tapeSpeedIps &&
      prev.pitchEnabled === transport.pitchEnabled
    ) {
      return;
    }
    const next = {
      state: transport.state,
      pitchFraction: transport.pitchFraction,
      tapeSpeedIps: transport.tapeSpeedIps,
      pitchEnabled: transport.pitchEnabled,
    };
    liveTransportMetaRef.current = next;
    setLiveTransportMeta(next);
  }, [
    transport.state,
    transport.pitchFraction,
    transport.tapeSpeedIps,
    transport.pitchEnabled,
  ]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = live.transport;
      const prev = liveTransportMetaRef.current;
      if (
        prev.state === next.state &&
        prev.pitchFraction === next.pitchFraction &&
        prev.tapeSpeedIps === next.tapeSpeedIps &&
        prev.pitchEnabled === next.pitchEnabled
      ) {
        return;
      }
      const patched = {
        state: next.state,
        pitchFraction: next.pitchFraction,
        tapeSpeedIps: next.tapeSpeedIps,
        pitchEnabled: next.pitchEnabled,
      };
      liveTransportMetaRef.current = patched;
      setLiveTransportMeta(patched);
    });
  }, [subscribeLiveTelemetry]);

  const nominalSpeedIps =
    hardwareConfig.controls.hasDualTapeSpeed &&
    (liveTransportMeta.tapeSpeedIps === 1.875 || liveTransportMeta.tapeSpeedIps === 3.75)
      ? liveTransportMeta.tapeSpeedIps
      : hardwareConfig.tapeSpeed.nominalSpeedIps;
  const nominalSpeedMetersPerSec = (nominalSpeedIps / 3.75) * 0.09525;
  const speedLabel = Math.abs(nominalSpeedIps - 1.875) < 0.05 ? '1⅞ ips' : '3¾ ips';
  const pitchPctLimit = Math.round(hardwareConfig.transport.pitchRangeFraction.value * 100);
  const isPitchActive = !hardwareConfig.controls.hasPitchEnableSwitch || liveTransportMeta.pitchEnabled !== false;
  const effectivePitchFraction = isPitchActive ? liveTransportMeta.pitchFraction : 0;

  const isFostex250 = hardwareConfig.identity.machineId === 'fostex-250';
  const counterDigits = hardwareConfig.controls.counterDigits ?? 3;

  const formId: TapeFormulationId = cassette.formulationId;
  const activeProfile = TAPE_PROFILES[formId] ?? TAPE_PROFILES['tdk-sa'];
  const isTypeIMismatch = activeProfile.tapeType === 'I';
  const selectValue: TapeFormulationId =
    formId === 'maxell-xlii' ? 'maxell-udxl-ii' : formId;

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge rounded-[4px] border-[1.5px] px-1.5 py-[2px] flex flex-col gap-[2px]"
    >
      {isFostex250 && (
        <div
          aria-hidden="true"
          className="fostex-louver-grille h-[7px] w-full rounded-[1px] mb-0"
        />
      )}
      {/* Top Row: Hand-drawn Cassette Well + Counter / Controls / Pitch */}
      <div className="grid grid-cols-1 sm:grid-cols-[225px_1fr] gap-1 items-stretch">
        {/* Cassette Well */}
        <div
          className={`case-well hardware-well px-1 py-[2px] flex flex-col justify-between gap-[1px] relative ${
            isFostex250 ? 'fostex-cassette-lid' : ''
          }`}
        >
          <div
            style={{ color: 'var(--case-well-muted)' }}
            className="flex items-center justify-between gap-1 text-[8px] font-mono leading-none px-0.5"
          >
            <span style={{ color: 'var(--case-well-ink)' }} className="font-semibold truncate">
              {isFostex250 ? `4-TRK · ${cassette.shellState.label}` : cassette.shellState.label}
            </span>
            <span className="whitespace-nowrap shrink-0">
              {isFostex250 ? `3¾ ips · ${cassette.lengthCode}` : cassette.lengthCode}
            </span>
          </div>

          <CassetteWellLiveVisual
            cassette={cassette}
            initialPositionMeters={transport.positionMeters}
            initialReelGeometry={reelGeometry}
            subscribeLiveTelemetry={subscribeLiveTelemetry}
            isFostex250={isFostex250}
            hardwareConfig={hardwareConfig}
            activeProfile={activeProfile}
          />
        </div>

        {/* Right: Counter + Formulation on Left, Pitch + Speed on Right */}
        <div className="case-panel px-1.5 py-[2px] grid grid-cols-[1fr_auto] gap-1 items-center">
          <div className="flex flex-col justify-between gap-[3px] min-w-0">
            {/* Row 1: Mechanical Counter + Reset / Zero Return */}
            <div className="flex flex-wrap items-center gap-1.5">
              <CassetteCounter244Leaf
                initialPositionMeters={transport.positionMeters}
                initialZeroReferenceMeters={transport.zeroReferenceMeters}
                subscribeLiveTelemetry={subscribeLiveTelemetry}
                nominalSpeedMetersPerSec={nominalSpeedMetersPerSec}
                counterDigits={counterDigits}
                isFostex250={isFostex250}
              />
              <button
                type="button"
                onClick={onResetCounter}
                className="case-drawn-btn px-1.5 py-0 text-[8.5px] font-mono font-bold cursor-pointer whitespace-nowrap leading-tight"
              >
                {counterDigits === 4 ? '0000 RESET' : '000 RESET'}
              </button>
              {hardwareConfig.controls.hasZeroReturn && (
                <button
                  type="button"
                  onClick={onZeroReturn}
                  className={`${
                    liveTransportMeta.state === 'ZERO_RETURN' ? 'case-drawn-btn-accent' : 'case-drawn-btn'
                  } px-1.5 py-0 text-[8.5px] font-display font-bold tracking-wider cursor-pointer whitespace-nowrap leading-tight`}
                >
                  ZERO RET
                </button>
              )}
            </div>

            {/* Row 2: Formulation CrO2 + Speed readout */}
            <div
              style={{ borderColor: 'var(--case-border-muted)' }}
              className="flex flex-wrap items-center justify-between gap-1 pt-[2px] border-t"
            >
              <div className="flex items-center gap-1 min-w-0">
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[8px] font-display font-bold tracking-wider whitespace-nowrap shrink-0"
                >
                  CINTA
                </span>
                <select
                  aria-label="Formulación de cinta cassette"
                  data-testid="cassette-formulation-select"
                  value={selectValue}
                  disabled={Boolean(cassette.isPermanentReference)}
                  onChange={(e) => onChangeFormulation(e.target.value as TapeFormulationId)}
                  title={
                    cassette.isPermanentReference
                      ? `${activeProfile.displayName} (bloqueada en cinta de referencia permanente)`
                      : activeProfile.displayName
                  }
                  className="case-select px-1.5 py-0 text-[8.5px] font-mono font-bold cursor-pointer max-w-[146px] disabled:opacity-70 disabled:cursor-not-allowed leading-tight"
                >
                  <optgroup label="Type II CrO₂ / High Bias (70 µs)">
                    {SELECTABLE_TAPE_FORMULATIONS.filter(
                      (id) => TAPE_PROFILES[id].tapeType === 'II'
                    ).map((id) => (
                      <option key={id} value={id}>
                        {TAPE_PROFILES[id].shortName} (70µs)
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Type I Ferric / Normal Bias (120 µs)">
                    {SELECTABLE_TAPE_FORMULATIONS.filter(
                      (id) => TAPE_PROFILES[id].tapeType === 'I'
                    ).map((id) => (
                      <option key={id} value={id}>
                        {TAPE_PROFILES[id].shortName} (120µs)
                      </option>
                    ))}
                  </optgroup>
                </select>
                <span
                  data-testid="cassette-eq-badge"
                  style={{
                    color: isTypeIMismatch ? 'var(--case-accent)' : 'var(--case-ok)',
                    borderColor: 'var(--case-border-muted)',
                  }}
                  title={
                    isTypeIMismatch
                      ? 'Cinta Type I (120 µs) en deck calibrado fijo a High Bias 70 µs: mayor soplido férrico y compresión HF temprana'
                      : 'Cinta Type II (70 µs) emparejada con la calibración High Bias del chasis'
                  }
                  className="text-[7.5px] font-mono font-bold px-1 py-0 border rounded-[2px] whitespace-nowrap shrink-0"
                >
                  {isTypeIMismatch ? 'I · 120→70µs' : 'II · 70µs'}
                </span>
              </div>

              <div
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex items-center gap-1.5 text-[8.5px] font-mono tabular-nums whitespace-nowrap"
              >
                {hardwareConfig.controls.hasDualTapeSpeed && onChangeTapeSpeed ? (
                  <div
                    className="case-well flex items-center gap-0.5 p-[1px]"
                    title="Velocidad de cinta conmutable: 1⅞ ips (estándar) o 3¾ ips (alta velocidad)"
                  >
                    {(
                      [
                        { ips: 1.875 as const, label: '1⅞ ips' },
                        { ips: 3.75 as const, label: '3¾ ips' },
                      ] as const
                    ).map((sp) => {
                      const active = Math.abs(nominalSpeedIps - sp.ips) < 0.05;
                      return (
                        <button
                          key={sp.ips}
                          type="button"
                          data-testid={`tape-speed-${sp.ips === 1.875 ? '1875' : '375'}-btn`}
                          aria-pressed={active}
                          onClick={() => onChangeTapeSpeed(sp.ips)}
                          style={
                            active
                              ? {
                                  backgroundColor: 'var(--case-accent)',
                                  color: 'var(--case-accent-ink)',
                                }
                              : { color: 'var(--case-well-muted)' }
                          }
                          className="px-1 py-0 text-[7.5px] font-display font-bold rounded-[2px] whitespace-nowrap cursor-pointer"
                        >
                          {sp.label}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span>{speedLabel}</span>
                )}
                <span>·</span>
                <span
                  style={{
                    color: effectivePitchFraction === 0 ? 'var(--case-ink-muted)' : 'var(--case-accent)',
                  }}
                  className="font-semibold"
                >
                  {(nominalSpeedIps * (1 + effectivePitchFraction)).toFixed(2)} ips
                </span>
                {hardwareConfig.controls.hasPitchEnableSwitch && onTogglePitchEnabled && (
                  <button
                    type="button"
                    data-testid="pitch-enable-btn"
                    aria-pressed={isPitchActive}
                    onClick={() => onTogglePitchEnabled(!isPitchActive)}
                    title="Activar o desactivar Pitch Control (±12%)"
                    style={
                      isPitchActive
                        ? {
                            backgroundColor: 'var(--case-ok)',
                            color: 'var(--case-ok-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`px-1 py-0 text-[6.5px] font-mono font-bold rounded-[2px] border cursor-pointer leading-tight ${
                      isPitchActive ? '' : 'case-drawn-btn'
                    }`}
                  >
                    PITCH {isPitchActive ? 'ON' : 'OFF'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Right compact Pitch Knob */}
          <div
            style={{ borderColor: 'var(--case-border-muted)' }}
            className="pl-2 border-l flex flex-col items-center justify-center shrink-0"
          >
            <RotaryKnob
              label={`PITCH ±${pitchPctLimit}%`}
              value={liveTransportMeta.pitchFraction * 100}
              min={-pitchPctLimit}
              max={pitchPctLimit}
              defaultValue={0}
              step={0.5}
              capColor={isFostex250 ? 'dark' : 'amber'}
              size="xs"
              centerDetent
              darkPanel
              disabled={!isPitchActive}
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`}
              onChange={(pct) => onChangePitch(pct / 100)}
            />
          </div>
        </div>
      </div>

      {/* Permanent Reference / Compatibility / Lab Readout Strip */}
      {(cassette.isPermanentReference ||
        experimentalLabEnabled ||
        (compatibility && compatibility.caseType !== 'A')) && (
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="case-panel px-1.5 py-0 flex flex-wrap items-center justify-between gap-1 text-[8px] font-mono tabular-nums"
        >
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {cassette.isPermanentReference && (
              <span
                data-testid="bay-permanent-ref-badge"
                style={{
                  backgroundColor: 'var(--case-accent-2)',
                  color: 'var(--case-accent-2-ink)',
                }}
                className="px-1.5 py-0 rounded-[2px] font-bold whitespace-nowrap"
              >
                REF. PERMANENTE · SOLO LECTURA
              </span>
            )}
            {compatibility && compatibility.caseType !== 'A' && (
              <span
                data-testid="bay-compatibility-badge"
                style={{
                  backgroundColor:
                    compatibility.caseType === 'D'
                      ? 'var(--case-danger)'
                      : compatibility.caseType === 'C'
                      ? 'var(--case-accent-2)'
                      : 'var(--case-accent)',
                  color:
                    compatibility.caseType === 'D'
                      ? 'var(--case-danger-ink)'
                      : compatibility.caseType === 'C'
                      ? 'var(--case-accent-2-ink)'
                      : 'var(--case-accent-ink)',
                }}
                className="px-1.5 py-0 rounded-[2px] font-bold whitespace-nowrap"
              >
                CLASE {compatibility.caseType} · ×{compatibility.playbackRateMultiplier.toFixed(2)}
              </span>
            )}
            {experimentalLabEnabled && (
              <span
                style={{
                  backgroundColor: 'var(--case-accent)',
                  color: 'var(--case-accent-ink)',
                }}
                className="px-1.5 py-0 rounded-[2px] font-bold whitespace-nowrap"
              >
                LAB EXPERIMENTAL
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {cassette.isPermanentReference && onDuplicatePermanentReference && (
              <button
                type="button"
                onClick={onDuplicatePermanentReference}
                className="case-drawn-btn-accent px-1.5 py-0 text-[8px] font-mono font-bold cursor-pointer whitespace-nowrap"
              >
                Duplicar editable
              </button>
            )}
            {onOpenCompatibilityLab && (
              <button
                type="button"
                onClick={onOpenCompatibilityLab}
                className="case-drawn-btn px-1.5 py-0 text-[8px] font-mono cursor-pointer whitespace-nowrap"
              >
                Compat. / Lab
              </button>
            )}
          </div>
        </div>
      )}

      {/* Interactive Horizontal Timeline Bar */}
      <TapeTimelinePanel
        cassette={cassette}
        transport={transport}
        subscribeLiveTelemetry={subscribeLiveTelemetry}
        tracks={tracks}
        signalActivity={signalActivity}
        loop={loop}
        loopError={loopError}
        nominalSpeedMetersPerSec={nominalSpeedMetersPerSec}
        counterDigits={counterDigits as 3 | 4}
        onSeekMeters={onSeekMeters}
        onSetLoopIn={onSetLoopIn}
        onSetLoopOut={onSetLoopOut}
        onClearLoop={onClearLoop}
      />
    </div>
  );
});
