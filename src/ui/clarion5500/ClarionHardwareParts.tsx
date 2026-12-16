import React, { useEffect, useRef } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import type { TransportStateName } from '../../session/Session';

/**
 * Heavy external black angled steel rack grab handles flanking both sides of XD-5500 & XA-5500.
 */
export const ClarionRackHandleSide: React.FC<{ side: 'left' | 'right' }> = React.memo(({ side }) => {
  const isLeft = side === 'left';
  return (
    <div
      aria-hidden="true"
      className={`hidden md:flex flex-col justify-between w-[22px] shrink-0 py-1.5 select-none ${
        isLeft ? 'items-end pr-0' : 'items-start pl-0'
      }`}
    >
      {/* Top horizontal mounting bracket */}
      <div
        className={`clarion-rack-bracket h-[18px] w-full flex items-center ${
          isLeft ? 'justify-start pl-1 rounded-l-[2px]' : 'justify-end pr-1 rounded-r-[2px]'
        }`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-[#3f4146] border border-[#050505]" />
      </div>

      {/* Main vertical black tubular steel grab bar */}
      <div
        className={`clarion-rack-handle-bar flex-1 w-[12px] -my-[2px] ${
          isLeft ? 'mr-auto ml-[1px] rounded-l-[2px]' : 'ml-auto mr-[1px] rounded-r-[2px]'
        }`}
      />

      {/* Bottom horizontal mounting bracket */}
      <div
        className={`clarion-rack-bracket h-[18px] w-full flex items-center ${
          isLeft ? 'justify-start pl-1 rounded-l-[2px]' : 'justify-end pr-1 rounded-r-[2px]'
        }`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-[#3f4146] border border-[#050505]" />
      </div>
    </div>
  );
});

/**
 * 8-pin DIN REMOTE jack socket (bottom-left of both XD-5500 & XA-5500).
 */
export const ClarionDinJack: React.FC<{ label?: string; linked?: boolean }> = React.memo(
  ({ label = 'REMOTE', linked = false }) => (
    <div className="flex flex-col items-center gap-0.5 select-none">
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="10" fill="#2c2b28" stroke="#121210" strokeWidth="1.5" />
        <circle cx="12" cy="12" r="7.2" fill="#0e0f12" stroke="#57544c" strokeWidth="1" />
        {/* 8-pin DIN pinholes */}
        <circle cx="12" cy="7.5" r="0.9" fill="#9ca3af" />
        <circle cx="8.6" cy="9" r="0.9" fill="#9ca3af" />
        <circle cx="15.4" cy="9" r="0.9" fill="#9ca3af" />
        <circle cx="7.6" cy="12.5" r="0.9" fill="#9ca3af" />
        <circle cx="16.4" cy="12.5" r="0.9" fill="#9ca3af" />
        <circle cx="9.6" cy="15.7" r="0.9" fill="#9ca3af" />
        <circle cx="14.4" cy="15.7" r="0.9" fill="#9ca3af" />
        <circle cx="12" cy="12" r="0.9" fill="#9ca3af" />
        {linked && <circle cx="19.5" cy="4.5" r="2.2" fill="#84cc16" />}
      </svg>
      <span className="text-[6px] font-mono font-bold tracking-wider uppercase leading-none opacity-85">
        {label}
      </span>
    </div>
  )
);

/**
 * 1/4" TRS/TS metal nut jack graphic (INPUT 1-4, PHONES, FOOTSW).
 */
export const ClarionQuarterInchJack: React.FC<{ label: string; darkPlate?: boolean }> = React.memo(
  ({ label, darkPlate = false }) => (
    <div className="flex flex-col items-center gap-0.5 select-none">
      <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
        <polygon
          points="10,1.5 17.5,5.8 17.5,14.2 10,18.5 2.5,14.2 2.5,5.8"
          fill={darkPlate ? '#878279' : '#9c968c'}
          stroke="#1c1b18"
          strokeWidth="1.2"
        />
        <circle cx="10" cy="10" r="5.6" fill="#3a3833" stroke="#181715" strokeWidth="1" />
        <circle cx="10" cy="10" r="3.4" fill="#090a0c" />
      </svg>
      <span
        className={`text-[6.5px] font-mono font-bold tracking-wider uppercase leading-none ${
          darkPlate ? 'text-[#e5e1d8]' : 'text-[#1c1b18]'
        }`}
      >
        {label}
      </span>
    </div>
  )
);

/**
 * Clarion 1983 dark rectangular push-button with illuminated bottom LED stripe.
 */
export const ClarionLedBarKey: React.FC<{
  label: string;
  active?: boolean;
  ledColor?: 'green' | 'amber' | 'red' | 'cyan';
  blink?: boolean;
  onClick?: () => void;
  title?: string;
  testId?: string;
  className?: string;
}> = ({
  label,
  active = false,
  ledColor = 'green',
  blink = false,
  onClick,
  title,
  testId,
  className = '',
}) => {
  const ledLitClass =
    ledColor === 'red'
      ? 'bg-[#ef4444] shadow-[0_0_6px_rgba(239,68,68,0.9)]'
      : ledColor === 'amber'
      ? 'bg-[#f59e0b] shadow-[0_0_6px_rgba(245,158,11,0.85)]'
      : ledColor === 'cyan'
      ? 'bg-[#38bdf8] shadow-[0_0_6px_rgba(56,189,248,0.85)]'
      : 'bg-[#84cc16] shadow-[0_0_6px_rgba(132,204,22,0.85)]';

  const ledDimClass =
    ledColor === 'red'
      ? 'bg-[#3d1717]'
      : ledColor === 'amber'
      ? 'bg-[#3c2a10]'
      : ledColor === 'cyan'
      ? 'bg-[#122a38]'
      : 'bg-[#1f3011]';

  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={`clarion-led-key px-1 pt-1 pb-[5px] text-[7px] font-mono font-bold tracking-tight uppercase leading-none flex flex-col items-center justify-center cursor-pointer ${
        active ? 'text-[#f8fafc]' : 'text-[#b5bcc7]'
      } ${className}`}
    >
      <span className="truncate max-w-full">{label}</span>
      <span
        aria-hidden="true"
        className={`absolute left-[3px] right-[3px] bottom-[2px] h-[2.5px] rounded-[1px] transition-colors ${
          active ? ledLitClass : ledDimClass
        } ${active && blink ? 'case-led-blink' : ''}`}
      />
    </button>
  );
};

/**
 * Smoked-acrylic cassette viewing door for XD-5500 (light champagne bezel) and XA-5500 (dark gunmetal bezel).
 */
export const ClarionCassetteWindow: React.FC<{
  cassette: CassetteState | null;
  positionMeters: number;
  transportState: TransportStateName;
  variant: 'xd' | 'xa';
  legend: string;
  onDoorClick?: () => void;
  title?: string;
}> = React.memo(
  ({ cassette, positionMeters, transportState, variant, legend, onDoorClick, title }) => {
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
        leftReelRef.current?.setAttribute('transform', `rotate(${angleRef.current.toFixed(1)} 78 52)`);
        rightReelRef.current?.setAttribute('transform', `rotate(${angleRef.current.toFixed(1)} 182 52)`);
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
    const supplyR = 23 - ratio * 9;
    const takeUpR = 14 + ratio * 9;
    const profile = cassette ? TAPE_PROFILES[cassette.formulationId] : undefined;
    const teeth = [0, 60, 120, 180, 240, 300];

    const DoorWrapper = onDoorClick ? 'button' : 'div';

    return (
      <DoorWrapper
        {...(onDoorClick ? { type: 'button' as const, onClick: onDoorClick } : {})}
        title={title}
        className={`w-full rounded-[3px] p-1.5 flex flex-col gap-1 text-left ${
          variant === 'xd' ? 'clarion-cassette-door' : 'clarion-cassette-door-dark'
        } ${onDoorClick ? 'cursor-pointer hover:brightness-[1.03]' : ''}`}
      >
        <div
          style={{ contain: 'layout style paint' }}
          className="clarion-cassette-window rounded-[2px] p-1.5 relative overflow-hidden"
        >
          <svg viewBox="0 0 260 104" className="w-full h-auto block" aria-hidden="true">
            {/* Cassette shell inside well */}
            <rect
              x="6"
              y="5"
              width="248"
              height="94"
              rx="4"
              fill="#232529"
              stroke="#484b52"
              strokeWidth="1.2"
            />
            {/* Label strip */}
            <rect x="20" y="12" width="220" height="58" rx="2.5" fill="#d8d4ca" />
            <rect
              x="20"
              y="12"
              width="220"
              height="12"
              rx="2"
              fill={profile?.labelAccent ?? (variant === 'xd' ? '#3d4450' : '#4a5d32')}
            />
            <text
              x="26"
              y="20.5"
              fontSize="7"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
              fill="#ffffff"
            >
              {cassette
                ? `${cassette.shellState.label.slice(0, 22)} · ${profile?.shortName ?? cassette.formulationId}`
                : 'NO CASSETTE'}
            </text>
            <text
              x="234"
              y="20.5"
              textAnchor="end"
              fontSize="7"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
              fill="#ffffff"
            >
              {cassette?.lengthCode ?? 'C-60'}
            </text>

            {/* Tape window cutout */}
            <rect
              x="44"
              y="31"
              width="172"
              height="40"
              rx="3"
              fill="#121417"
              stroke="#43464d"
              strokeWidth="1"
            />

            {/* Supply & take-up tape packs */}
            <circle cx="78" cy="52" r={supplyR} fill="#251d18" stroke="#3c322c" strokeWidth="0.8" />
            <circle cx="182" cy="52" r={takeUpR} fill="#251d18" stroke="#3c322c" strokeWidth="0.8" />

            {/* Left reel hub */}
            <g ref={leftReelRef} transform="rotate(0 78 52)">
              <circle cx="78" cy="52" r="11" fill="#e6e2d8" stroke="#18191c" strokeWidth="1.2" />
              <circle cx="78" cy="52" r="5" fill="#121417" />
              {teeth.map((deg) => (
                <rect
                  key={deg}
                  x="76.8"
                  y="41.5"
                  width="2.4"
                  height="4"
                  fill="#121417"
                  transform={`rotate(${deg} 78 52)`}
                />
              ))}
            </g>

            {/* Right reel hub */}
            <g ref={rightReelRef} transform="rotate(0 182 52)">
              <circle cx="182" cy="52" r="11" fill="#e6e2d8" stroke="#18191c" strokeWidth="1.2" />
              <circle cx="182" cy="52" r="5" fill="#121417" />
              {teeth.map((deg) => (
                <rect
                  key={deg}
                  x="180.8"
                  y="41.5"
                  width="2.4"
                  height="4"
                  fill="#121417"
                  transform={`rotate(${deg} 182 52)`}
                />
              ))}
            </g>

            {/* Center tape window bridge */}
            <rect
              x="98"
              y="43"
              width="64"
              height="18"
              rx="1.5"
              fill="#191b1f"
              stroke="#4b4e56"
              strokeWidth="0.9"
            />
            <line x1="104" y1="52" x2="156" y2="52" stroke="#4b5563" strokeWidth="1.5" />
            <line
              x1="104"
              y1="52"
              x2={104 + ratio * 52}
              y2="52"
              stroke={variant === 'xd' ? '#e59326' : '#8cc63f'}
              strokeWidth="2"
            />

            {/* Bottom head trapezoid */}
            <path d="M 48 99 L 60 79 L 200 79 L 212 99 Z" fill="#1b1c20" stroke="#3c3f46" strokeWidth="1" />
            <circle cx="72" cy="89" r="3" fill="#0d0e11" />
            <circle cx="188" cy="89" r="3" fill="#0d0e11" />

            {/* Smoked glass diagonal reflection */}
            <polygon
              points="16,6 92,6 32,98 6,98"
              fill="rgba(255, 255, 255, 0.045)"
            />
          </svg>
        </div>

        <div
          className={`flex items-center justify-between px-1 text-[7px] font-mono font-bold tracking-[0.12em] uppercase ${
            variant === 'xd' ? 'text-[#22201c]' : 'text-[#e5e1d8]'
          }`}
        >
          <span>{legend}</span>
          <span className="tabular-nums opacity-80">
            {transportState === 'STOP' ? 'STOP' : transportState}
          </span>
        </div>
      </DoorWrapper>
    );
  }
);

/**
 * Horizontal PAN slider (L — C — R) authentic to the Clarion XD-5500 channel strips.
 */
export const ClarionPanSlider: React.FC<{
  channelNumber: number;
  value: number; // -1 to +1
  onChange: (next: number) => void;
  onTouchChange?: (touched: boolean) => void;
}> = React.memo(({ channelNumber, value, onChange, onTouchChange }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRectRef = useRef<DOMRect | null>(null);
  const draggingRef = useRef(false);
  const isTouchedRef = useRef(false);
  const onTouchChangeRef = useRef(onTouchChange);
  onTouchChangeRef.current = onTouchChange;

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

  const updateFromClientX = (clientX: number) => {
    const el = trackRef.current;
    const rect = dragRectRef.current ?? el?.getBoundingClientRect() ?? null;
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    let next = ratio * 2 - 1;
    if (Math.abs(next) < 0.06) next = 0;
    onChange(Number(next.toFixed(2)));
  };

  const pct = ((Math.max(-1, Math.min(1, value)) + 1) / 2) * 100;
  const labelText =
    Math.abs(value) < 0.04 ? 'C' : value < 0 ? `L${Math.round(-value * 10)}` : `R${Math.round(value * 10)}`;

  return (
    <div className="w-full flex flex-col gap-[2px] select-none px-0.5">
      <div className="flex items-center justify-between text-[6.5px] font-mono font-bold text-[#1f1e1a] leading-none">
        <span>L</span>
        <span className="tracking-wider">PAN · {labelText}</span>
        <span>R</span>
      </div>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={`Pan canal ${channelNumber} XD-5500`}
        aria-valuemin={-1}
        aria-valuemax={1}
        aria-valuenow={Number(value.toFixed(2))}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingRef.current = true;
          dragRectRef.current = trackRef.current?.getBoundingClientRect() ?? null;
          notifyTouch(true);
          e.currentTarget.setPointerCapture?.(e.pointerId);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          updateFromClientX(e.clientX);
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
        onDoubleClick={() => onChange(0)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            onChange(Math.min(1, Number((value + 0.1).toFixed(2))));
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            onChange(Math.max(-1, Number((value - 0.1).toFixed(2))));
          }
        }}
        title={`PAN CH ${channelNumber}: ${labelText} (Doble clic para centrar)`}
        className="relative h-[16px] w-full flex items-center cursor-ew-resize touch-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[#181715]"
      >
        {/* Center detent mark */}
        <span className="pointer-events-none absolute left-1/2 -translate-x-1/2 top-0 bottom-0 w-[1px] bg-[#2f2c26]/70" />
        {/* Horizontal recessed slot */}
        <div className="w-full h-[5px] bg-[#121316] border border-[#3d3a33] rounded-full" />
        {/* Horizontal pewter fader cap */}
        <div
          style={{
            transform: `translate3d(${pct.toFixed(3)}%, 0, 0)`,
            willChange: 'transform',
          }}
          className="pointer-events-none absolute inset-0"
        >
          <div className="pointer-events-none absolute top-[1px] left-0 -translate-x-1/2 w-[14px] h-[14px] bg-[#2a2926] border border-[#0c0c0b] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.28)] flex items-center justify-center">
            <span className="w-[1.5px] h-[10px] bg-[#f4f1ea]" />
          </div>
        </div>
      </div>
    </div>
  );
});

const ClarionFaderTicks = React.memo<{ centerDetent: boolean }>(({ centerDetent }) => (
  <div className="pointer-events-none absolute inset-x-0 inset-y-[5px] flex flex-col justify-between">
    {[0, 1, 2, 3, 4].map((tick) => (
      <div key={tick} className="flex items-center justify-between w-full">
        <span
          className={`block h-[1px] ${
            centerDetent && tick === 2
              ? 'w-[6px] bg-[#8cc63f]'
              : 'w-[4px] bg-[#c9c3b6]/60'
          }`}
        />
        <span
          className={`block h-[1px] ${
            centerDetent && tick === 2
              ? 'w-[6px] bg-[#8cc63f]'
              : 'w-[4px] bg-[#c9c3b6]/60'
          }`}
        />
      </div>
    ))}
  </div>
));

/**
 * True vertical slider rail for XA-5500 upper-right banks (7-Band GEQ, Echo, Rhythm)
 * without CSS -rotate-90 clipping bugs, while preserving an accessible native range input.
 */
export const ClarionVerticalBankFader: React.FC<{
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  displayText: string;
  disabled?: boolean;
  centerDetent?: boolean;
  testId?: string;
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
    centerDetent = false,
    testId,
    onChange,
    onTouchChange,
  }) => {
    const railRef = useRef<HTMLDivElement>(null);
    const dragRectRef = useRef<DOMRect | null>(null);
    const draggingRef = useRef(false);
    const isTouchedRef = useRef(false);
    const onTouchChangeRef = useRef(onTouchChange);
    onTouchChangeRef.current = onTouchChange;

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

    const normalized = Math.max(0, Math.min(1, (value - min) / Math.max(1e-6, max - min)));

    const updateFromClientY = (clientY: number) => {
      if (disabled) return;
      const el = railRef.current;
      const rect = dragRectRef.current ?? el?.getBoundingClientRect() ?? null;
      if (!rect) return;
      const rawRatio = 1 - (clientY - rect.top) / Math.max(1, rect.height);
      const clamped = Math.max(0, Math.min(1, rawRatio));
      let next = min + clamped * (max - min);
      if (centerDetent) {
        const mid = (min + max) / 2;
        if (Math.abs(next - mid) < (max - min) * 0.04) {
          next = mid;
        }
      }
      next = Math.round(next / step) * step;
      next = Math.max(min, Math.min(max, Number(next.toFixed(4))));
      onChange(next);
    };

    return (
      <div
        className={`flex flex-col items-center gap-0.5 select-none ${
          disabled ? 'opacity-45' : ''
        }`}
      >
        <span className="text-[7px] font-mono tabular-nums text-[#e8e4db] leading-none">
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
          title={`${ariaLabel}: ${displayText} (Doble clic para restablecer)`}
          className={`relative w-[22px] h-[68px] flex items-center justify-center touch-none ${
            disabled ? 'cursor-not-allowed' : 'cursor-ns-resize'
          }`}
        >
          {/* Graduated scale ticks behind the cap */}
          <ClarionFaderTicks centerDetent={centerDetent} />

          {/* Dark recessed vertical slot */}
          <div className="w-[4px] h-[60px] bg-[#101114] border border-[#2d2b26] rounded-full pointer-events-none" />

          {/* Physical pewter slider cap */}
          <div
            style={{
              transform: `translate3d(0, ${((1 - normalized) * 100).toFixed(3)}%, 0)`,
              willChange: 'transform',
            }}
            className="pointer-events-none absolute inset-x-0 top-0 bottom-[12px]"
          >
            <div className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 w-[18px] h-[12px] bg-[#2e2c27] border border-[#0b0b0a] rounded-[2px] shadow-[0_1.5px_3px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.26)] flex items-center justify-center">
              <span className="w-3 h-[1.5px] bg-[#f4f1ea]" />
            </div>
          </div>

          {/* Native range input (accessible + preserves programmatic fireEvent.change in tests) */}
          <input
            type="range"
            aria-label={ariaLabel}
            data-testid={testId}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(Number(e.target.value))}
            className="sr-only"
          />
        </div>

        <span className="text-[7px] font-mono font-bold text-[#f0ede5] leading-none tracking-tight">
          {label}
        </span>
      </div>
    );
  }
);
