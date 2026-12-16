import React, { useEffect, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import { createIdleStageMeterTelemetry, StageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import type { TransportStateName } from '../../session/Session';

const HUB_TEETH = [0, 60, 120, 180, 240, 300] as const;

/**
 * Smoked-acrylic cassette viewing door modeled after the 1983 MAHAYA MT44 Multitrack Cassette Recorder.
 */
export const YamahaCassetteWindow: React.FC<{
  cassette?: CassetteState | null;
  positionMeters: number;
  transportState: TransportStateName;
  isFourTrack: boolean;
  onDoorClick?: () => void;
  title?: string;
}> = React.memo(
  ({
    cassette = null,
    positionMeters,
    transportState,
    isFourTrack,
    onDoorClick,
    title = 'Abrir biblioteca y gestión de cassettes',
  }) => {
    const leftReelRef = useRef<SVGGElement>(null);
    const rightReelRef = useRef<SVGGElement>(null);
    const angleRef = useRef(0);

    const speedDir =
      transportState === 'REWIND' || transportState === 'ZERO_RETURN'
        ? -2.8
        : transportState === 'FAST_FORWARD'
        ? 2.8
        : transportState === 'PLAY' || transportState === 'RECORD'
        ? 1.0
        : 0;

    useEffect(() => {
      if (speedDir === 0) return;
      if (
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ) {
        return;
      }
      let rafId = 0;
      let cancelled = false;
      let last = performance.now();
      const tick = (now: number) => {
        if (cancelled) return;
        if (typeof document !== 'undefined' && document.hidden) {
          rafId = 0;
          return;
        }
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        angleRef.current = (angleRef.current + speedDir * dt * 135) % 360;
        leftReelRef.current?.setAttribute('transform', `rotate(${angleRef.current.toFixed(1)} 78 49)`);
        rightReelRef.current?.setAttribute(
          'transform',
          `rotate(${angleRef.current.toFixed(1)} 182 49)`
        );
        rafId = requestAnimationFrame(tick);
      };
      const startIfVisible = () => {
        if (cancelled || rafId !== 0) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        last = performance.now();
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
    }, [speedDir]);

    const totalLen = Math.max(1, cassette?.totalLengthMeters ?? 85);
    const ratio = Math.max(0, Math.min(1, positionMeters / totalLen));
    const supplyR = 21 - ratio * 8;
    const takeUpR = 13 + ratio * 8;
    const profile = cassette ? TAPE_PROFILES[cassette.formulationId] : undefined;
    const labelTitle = cassette
      ? `${cassette.shellState.label.slice(0, 20)} · ${profile?.shortName ?? cassette.formulationId}`
      : 'CrO₂ TYPE II · 70µs';
    const lengthText = cassette?.lengthCode ?? 'C-60';

    const Wrapper = onDoorClick ? 'button' : 'div';

    return (
      <Wrapper
        {...(onDoorClick ? { type: 'button' as const, onClick: onDoorClick } : {})}
        title={onDoorClick ? title : undefined}
        className={`w-full yamaha-cassette-door rounded-[3px] p-1 flex flex-col gap-1 text-left ${
          onDoorClick ? 'cursor-pointer hover:brightness-[1.04]' : ''
        }`}
      >
        <div
          style={{ contain: 'layout style paint' }}
          className="yamaha-dark-bay rounded-[2px] p-1 relative overflow-hidden"
        >
          <svg viewBox="0 0 260 94" className="w-full h-auto block" aria-hidden="true">
            {/* Cassette shell */}
            <rect
              x="6"
              y="4"
              width="248"
              height="86"
              rx="4"
              fill="#1d2026"
              stroke="#474d58"
              strokeWidth="1.2"
            />
            {/* Label strip */}
            <rect x="20" y="10" width="220" height="52" rx="2" fill="#d5dae0" />
            <rect
              x="20"
              y="10"
              width="220"
              height="11"
              rx="1.5"
              fill={profile?.labelAccent ?? '#304760'}
            />
            <text
              x="26"
              y="18"
              fontSize="6.8"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
              fill="#ffffff"
            >
              {labelTitle}
            </text>
            <text
              x="234"
              y="18"
              textAnchor="end"
              fontSize="6.8"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
              fill="#ffffff"
            >
              {lengthText}
            </text>

            {/* Recessed viewing cutout */}
            <rect
              x="44"
              y="28"
              width="172"
              height="36"
              rx="3"
              fill="#101318"
              stroke="#404652"
              strokeWidth="1"
            />

            {/* Supply & take-up tape packs */}
            <circle cx="78" cy="49" r={supplyR} fill="#251d18" stroke="#3c332d" strokeWidth="0.8" />
            <circle cx="182" cy="49" r={takeUpR} fill="#251d18" stroke="#3c332d" strokeWidth="0.8" />

            {/* Left reel hub */}
            <g ref={leftReelRef} transform="rotate(0 78 49)">
              <circle cx="78" cy="49" r="10.2" fill="#e6eaf0" stroke="#14171c" strokeWidth="1.2" />
              <circle cx="78" cy="49" r="4.6" fill="#0f1217" />
              {HUB_TEETH.map((deg) => (
                <rect
                  key={deg}
                  x="76.9"
                  y="39.2"
                  width="2.2"
                  height="3.6"
                  fill="#0f1217"
                  transform={`rotate(${deg} 78 49)`}
                />
              ))}
            </g>

            {/* Right reel hub */}
            <g ref={rightReelRef} transform="rotate(0 182 49)">
              <circle cx="182" cy="49" r="10.2" fill="#e6eaf0" stroke="#14171c" strokeWidth="1.2" />
              <circle cx="182" cy="49" r="4.6" fill="#0f1217" />
              {HUB_TEETH.map((deg) => (
                <rect
                  key={deg}
                  x="180.9"
                  y="39.2"
                  width="2.2"
                  height="3.6"
                  fill="#0f1217"
                  transform={`rotate(${deg} 182 49)`}
                />
              ))}
            </g>

            {/* Center bridge & tape progress bar */}
            <rect
              x="98"
              y="40"
              width="64"
              height="18"
              rx="1.5"
              fill="#171a20"
              stroke="#484f5c"
              strokeWidth="0.9"
            />
            <line x1="104" y1="49" x2="156" y2="49" stroke="#3f4756" strokeWidth="1.5" />
            <line
              x1="104"
              y1="49"
              x2={104 + ratio * 52}
              y2="49"
              stroke={isFourTrack ? '#6d9ac8' : '#f59e0b'}
              strokeWidth="2"
            />

            {/* Bottom head trapezoid */}
            <path d="M 50 90 L 62 72 L 198 72 L 210 90 Z" fill="#181b21" stroke="#393f4a" strokeWidth="1" />
            <circle cx="74" cy="81" r="2.8" fill="#0c0e12" />
            <circle cx="186" cy="81" r="2.8" fill="#0c0e12" />

            {/* Smoked glass diagonal sheen */}
            <polygon points="16,5 94,5 32,89 6,89" fill="rgba(255, 255, 255, 0.045)" />
          </svg>
        </div>

        {/* MT44 lower door strip with signature directional triangle + model badge */}
        <div className="flex items-center justify-between px-1.5 pt-0.5 pb-0.5 border-t border-black/30">
          <div className="flex items-center gap-1.5">
            <span className="font-display font-bold text-[8.5px] tracking-[0.16em] text-[#f2f5f9]">
              MAHAYA
            </span>
            <span className="text-[7px] font-mono font-bold text-[#d5dbe4] tracking-wider">
              MT44
            </span>
          </div>
          <svg width="24" height="6" viewBox="0 0 24 6" aria-hidden="true">
            <polygon points="0,3 20,0.6 20,5.4" fill="none" stroke="#e2e8f0" strokeWidth="0.9" />
          </svg>
          <span className="text-[7px] font-mono font-bold tabular-nums text-[#e6ebf2]">
            {transportState}
          </span>
        </div>
      </Wrapper>
    );
  }
);

const YamahaFaderTicks = React.memo(() => (
  <div className="pointer-events-none absolute inset-x-[1px] inset-y-[5px] flex flex-col justify-between">
    {[0, 1, 2, 3, 4].map((tick) => (
      <div key={tick} className="flex items-center justify-between w-full">
        <span
          className={`block h-[1px] ${
            tick === 2 ? 'w-[6px] bg-[#6d9ac8]' : 'w-[4px] bg-[#d5dbe4]/65'
          }`}
        />
        <span
          className={`block h-[1px] ${
            tick === 2 ? 'w-[6px] bg-[#6d9ac8]' : 'w-[4px] bg-[#d5dbe4]/65'
          }`}
        />
      </div>
    ))}
  </div>
));

/**
 * Custom vertical slider rail for the MM30 7-Band Graphic EQ (±12 dB)
 * eliminating browser-rotated native ranges while keeping an accessible sr-only input.
 */
export const YamahaVerticalBankFader: React.FC<{
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  displayText: string;
  disabled?: boolean;
  onChange: (next: number) => void;
  onTouchChange?: (touched: boolean) => void;
}> = React.memo(
  ({
    label,
    ariaLabel,
    value,
    min,
    max,
    step,
    defaultValue,
    displayText,
    disabled = false,
    onChange,
    onTouchChange,
  }) => {
    const railRef = useRef<HTMLDivElement>(null);
    const dragRectRef = useRef<DOMRect | null>(null);
    const draggingRef = useRef(false);
    const isTouchedRef = useRef(false);
    const onTouchChangeRef = useRef(onTouchChange);
    onTouchChangeRef.current = onTouchChange;
    const normalized = Math.max(0, Math.min(1, (value - min) / Math.max(1e-6, max - min)));

    const notifyTouch = React.useCallback((touched: boolean) => {
      if (isTouchedRef.current === touched) return;
      isTouchedRef.current = touched;
      onTouchChangeRef.current?.(touched);
    }, []);

    React.useEffect(() => {
      return () => {
        if (isTouchedRef.current) {
          isTouchedRef.current = false;
          onTouchChangeRef.current?.(false);
        }
      };
    }, []);

    const updateFromClientY = (clientY: number) => {
      if (disabled) return;
      const el = railRef.current;
      const rect = dragRectRef.current ?? el?.getBoundingClientRect() ?? null;
      if (!rect) return;
      const rawRatio = 1 - (clientY - rect.top) / Math.max(1, rect.height);
      const clamped = Math.max(0, Math.min(1, rawRatio));
      let next = min + clamped * (max - min);
      const mid = (min + max) / 2;
      if (Math.abs(next - mid) < (max - min) * 0.045) {
        next = mid;
      }
      next = Math.round(next / step) * step;
      next = Math.max(min, Math.min(max, Number(next.toFixed(4))));
      onChange(next);
    };

    return (
      <div className={`flex flex-col items-center gap-0.5 select-none ${disabled ? 'opacity-45' : ''}`}>
        <span className="text-[7px] font-mono tabular-nums text-[#eef2f7] leading-none">
          {displayText}
        </span>

        <div
          ref={railRef}
          onPointerDown={(e) => {
            if (disabled) return;
            e.preventDefault();
            draggingRef.current = true;
            dragRectRef.current = railRef.current?.getBoundingClientRect() ?? null;
            notifyTouch(true);
            e.currentTarget.setPointerCapture?.(e.pointerId);
            updateFromClientY(e.clientY);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current || disabled) return;
            updateFromClientY(e.clientY);
          }}
          onPointerUp={(e) => {
            draggingRef.current = false;
            dragRectRef.current = null;
            notifyTouch(false);
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
            dragRectRef.current = null;
            notifyTouch(false);
          }}
          onDoubleClick={() => {
            if (!disabled) onChange(defaultValue);
          }}
          title={`${ariaLabel}: ${displayText} dB (Doble clic para 0 dB)`}
          className={`relative w-[24px] h-[72px] flex items-center justify-center touch-none ${
            disabled ? 'cursor-not-allowed' : 'cursor-ns-resize'
          }`}
        >
          {/* Graduated scale ticks */}
          <YamahaFaderTicks />

          {/* Dark recessed slot */}
          <div className="w-[4px] h-[64px] bg-[#0b0d11] border border-[#282d35] rounded-full pointer-events-none" />

          {/* Matte charcoal MM30 EQ slider cap with white center line */}
          <div
            style={{
              transform: `translate3d(0, ${((1 - normalized) * 100).toFixed(3)}%, 0)`,
              willChange: 'transform',
            }}
            className="pointer-events-none absolute inset-x-0 top-0 bottom-[12px]"
          >
            <div className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 w-[18px] h-[12px] bg-[#25282f] border border-[#0b0c0f] rounded-[2px] shadow-[0_1.5px_3px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.22)] flex items-center justify-center">
              <span className="w-3 h-[1.5px] bg-[#f4f7fb]" />
            </div>
          </div>

          {/* Native accessible range input */}
          <input
            type="range"
            aria-label={ariaLabel}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(Number(e.target.value))}
            className="sr-only"
          />
        </div>

        <span className="text-[7px] font-mono font-bold text-[#f2f5f9] leading-none tracking-tight">
          {label}
        </span>
      </div>
    );
  }
);

/**
 * 1/4" TRS/TS metal hex-nut jack icon authentic to the PB44 passive patchbay.
 */
export const YamahaQuarterInchJack: React.FC<{
  state?: 'idle' | 'selected' | 'used' | 'connected';
}> = React.memo(({ state = 'idle' }) => {
  const ringFill =
    state === 'selected'
      ? '#f59e0b'
      : state === 'connected'
      ? '#f97316'
      : state === 'used'
      ? '#22c55e'
      : '#2c3139';
  return (
    <svg width="14" height="14" viewBox="0 0 20 20" className="shrink-0" aria-hidden="true">
      <polygon
        points="10,1.5 17.5,5.8 17.5,14.2 10,18.5 2.5,14.2 2.5,5.8"
        fill="#a3abb5"
        stroke="#181b20"
        strokeWidth="1.2"
      />
      <circle cx="10" cy="10" r="5.6" fill={ringFill} stroke="#14171c" strokeWidth="1" />
      <circle cx="10" cy="10" r="3.1" fill="#080a0d" />
    </svg>
  );
});

const PEAK_THRESHOLDS = [-20, -10, -6, -3, 0, 3, 6] as const;

function peakLinearToDb(val: number): number {
  if (!Number.isFinite(val) || val <= 1e-4) return -60;
  return Math.max(-60, Math.min(12, 20 * Math.log10(val)));
}

function computeYamahaPeakMask(meter: StageMeterTelemetry): number {
  const db = peakLinearToDb(meter.peak || meter.instant);
  let mask = 0;
  for (let i = 0; i < PEAK_THRESHOLDS.length; i++) {
    if (db >= PEAK_THRESHOLDS[i]) mask |= 1 << i;
  }
  return mask;
}

const YamahaPeakHeaderScale = React.memo(() => (
  <div className="flex items-center justify-between text-[6.5px] font-mono text-[#9aa3b2] leading-none px-4">
    <span>dB</span>
    {PEAK_THRESHOLDS.map((th) => (
      <span key={th} className={th >= 0 ? 'text-[#f87171] font-bold' : ''}>
        {th > 0 ? `+${th}` : th}
      </span>
    ))}
  </div>
));

/**
 * Authentic MM30 horizontal smoked-glass PEAK LEVEL (LEFT / RIGHT) LED meter strip + POWER LED.
 */
export const YamahaPeakLevelStrip: React.FC<{
  initialMeters?: readonly [StageMeterTelemetry, StageMeterTelemetry];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialMeters, subscribeLiveTelemetry }) => {
  const [meters, setMeters] = useState<readonly [StageMeterTelemetry, StageMeterTelemetry]>(
    initialMeters ?? [createIdleStageMeterTelemetry(), createIdleStageMeterTelemetry()]
  );
  const metersRef = useRef(meters);
  metersRef.current = meters;

  useEffect(() => {
    if (!initialMeters) return;
    const prev = metersRef.current;
    if (
      prev[0].instant === initialMeters[0].instant &&
      prev[0].peak === initialMeters[0].peak &&
      prev[1].instant === initialMeters[1].instant &&
      prev[1].peak === initialMeters[1].peak
    ) {
      return;
    }
    metersRef.current = initialMeters;
    setMeters(initialMeters);
  }, [
    initialMeters?.[0]?.instant,
    initialMeters?.[0]?.peak,
    initialMeters?.[1]?.instant,
    initialMeters?.[1]?.peak,
  ]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = live.telemetry.masterMeters;
      if (!next) return;
      const prev = metersRef.current;
      if (
        prev[0].instant === next[0].instant &&
        prev[0].peak === next[0].peak &&
        prev[1].instant === next[1].instant &&
        prev[1].peak === next[1].peak
      ) {
        return;
      }
      if (
        computeYamahaPeakMask(prev[0]) === computeYamahaPeakMask(next[0]) &&
        computeYamahaPeakMask(prev[1]) === computeYamahaPeakMask(next[1])
      ) {
        return;
      }
      const cloned: readonly [StageMeterTelemetry, StageMeterTelemetry] = [{ ...next[0] }, { ...next[1] }];
      metersRef.current = cloned;
      setMeters(cloned);
    });
  }, [subscribeLiveTelemetry]);

  const dbL = peakLinearToDb(meters[0].peak || meters[0].instant);
  const dbR = peakLinearToDb(meters[1].peak || meters[1].instant);

  return (
    <div
      style={{ contain: 'layout style paint' }}
      className="yamaha-dark-bay rounded-[2px] px-2 py-1 flex items-center justify-between gap-2.5"
    >
      {/* POWER Indicator */}
      <div className="flex items-center gap-1 shrink-0">
        <span className="w-2 h-2 rounded-full bg-[#ef4444] shadow-[0_0_6px_rgba(239,68,68,0.85)] border border-[#7f1d1d]" />
        <span className="text-[7px] font-mono font-bold tracking-wider text-[#d5dbe4]">POWER</span>
      </div>

      {/* Horizontal LEFT / RIGHT Peak LED Bargraph */}
      <div className="flex-1 min-w-0 flex flex-col gap-[2px] max-w-[260px]">
        <YamahaPeakHeaderScale />
        {[
          { label: 'L', db: dbL },
          { label: 'R', db: dbR },
        ].map((row) => (
          <div key={row.label} className="flex items-center gap-1.5">
            <span className="text-[6.5px] font-mono font-bold text-[#cbd5e1] w-2 leading-none">
              {row.label}
            </span>
            <div className="flex-1 grid grid-cols-7 gap-[2px]">
              {PEAK_THRESHOLDS.map((th) => {
                const isRed = th >= 0;
                const lit = row.db >= th;
                return (
                  <span
                    key={th}
                    className={`h-[4px] rounded-[1px] ${
                      lit
                        ? isRed
                          ? 'bg-[#ef4444] shadow-[0_0_5px_rgba(239,68,68,0.8)]'
                          : 'bg-[#22c55e] shadow-[0_0_4px_rgba(34,197,94,0.7)]'
                        : isRed
                        ? 'bg-[#361618]'
                        : 'bg-[#122b1b]'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <span className="hidden sm:inline text-[7px] font-mono font-bold tracking-wider text-[#cbd5e1] shrink-0">
        PEAK LEVEL
      </span>
    </div>
  );
});
