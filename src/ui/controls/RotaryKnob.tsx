import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  InlineNumericValue,
  parseBasicNumericInput,
} from './InlineNumericValue';

export type KnobCapColor =
  | 'silver'
  | 'blue'
  | 'navy'
  | 'dark-blue'
  | 'red'
  | 'ivory'
  | 'amber'
  | 'dark-orange'
  | 'grey'
  | 'light-grey'
  | 'green'
  | 'dark';

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  step?: number;
  capColor?: KnobCapColor;
  pointerColor?: string;
  tickColor?: string;
  size?: 'xs' | 'sm' | 'md' | 'xl';
  centerDetent?: boolean;
  darkPanel?: boolean;
  disabled?: boolean;
  formatValue?: (val: number) => string;
  formatEditValue?: (val: number) => string;
  parseValue?: (raw: string) => number | null;
  onChange: (value: number) => void;
  onTouchChange?: (touched: boolean) => void;
}

const CAP_VAR_BG: Record<KnobCapColor, string> = {
  silver: 'var(--case-cap-silver)',
  blue: 'var(--case-cap-blue)',
  navy: 'var(--case-cap-navy)',
  'dark-blue': 'var(--case-cap-dark-blue)',
  red: 'var(--case-cap-red)',
  ivory: 'var(--case-cap-ivory)',
  amber: 'var(--case-cap-amber)',
  'dark-orange': 'var(--case-cap-dark-orange)',
  grey: 'var(--case-cap-grey)',
  'light-grey': 'var(--case-cap-light-grey)',
  green: 'var(--case-cap-green)',
  dark: 'var(--case-cap-dark)',
};

const KNOB_TICKS_STANDARD = Array.from({ length: 11 }, (_, idx) => {
  const tickAngle = ((-135 + idx * 27 - 90) * Math.PI) / 180;
  const r1 = 23.2;
  const r2 = idx === 0 || idx === 10 ? 27.6 : 26;
  return {
    idx,
    x1: 30 + Math.cos(tickAngle) * r1,
    y1: 28 + Math.sin(tickAngle) * r1,
    x2: 30 + Math.cos(tickAngle) * r2,
    y2: 28 + Math.sin(tickAngle) * r2,
    strokeWidth: idx === 0 || idx === 10 ? 1.55 : 1.05,
  };
});

const KNOB_TICKS_DETENT = Array.from({ length: 11 }, (_, idx) => {
  const tickAngle = ((-135 + idx * 27 - 90) * Math.PI) / 180;
  const r1 = 23.2;
  const r2 = idx === 5 ? 28.2 : idx === 0 || idx === 10 ? 27.6 : 26;
  return {
    idx,
    x1: 30 + Math.cos(tickAngle) * r1,
    y1: 28 + Math.sin(tickAngle) * r1,
    x2: 30 + Math.cos(tickAngle) * r2,
    y2: 28 + Math.sin(tickAngle) * r2,
    strokeWidth: idx === 5 ? 1.9 : 1.05,
  };
});

const KnobTicksSvg = React.memo<{
  width: number;
  height: number;
  centerDetent: boolean;
  stroke: string;
}>(({ width, height, centerDetent, stroke }) => {
  const ticks = centerDetent ? KNOB_TICKS_DETENT : KNOB_TICKS_STANDARD;
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 60 54"
      className="pointer-events-none absolute inset-0"
      aria-hidden="true"
    >
      {ticks.map((t) => (
        <line
          key={t.idx}
          x1={t.x1}
          y1={t.y1}
          x2={t.x2}
          y2={t.y2}
          stroke={stroke}
          strokeWidth={t.strokeWidth}
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
});

export const RotaryKnob: React.FC<RotaryKnobProps> = React.memo(({
  label,
  value,
  min,
  max,
  defaultValue,
  step,
  capColor = 'silver',
  pointerColor,
  tickColor,
  size = 'md',
  centerDetent = false,
  darkPanel = false,
  disabled = false,
  formatValue,
  formatEditValue,
  parseValue = parseBasicNumericInput,
  onChange,
  onTouchChange,
}) => {
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editSeed, setEditSeed] = useState<string | null>(null);
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const clickTimerRef = useRef<number | null>(null);
  const isTouchedRef = useRef(false);
  const onTouchChangeRef = useRef(onTouchChange);
  onTouchChangeRef.current = onTouchChange;
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const startValRef = useRef(value);
  const lastEmittedRef = useRef(value);
  const sliderRef = useRef<HTMLDivElement>(null);

  const notifyTouch = useCallback((touched: boolean) => {
    if (isTouchedRef.current === touched) return;
    isTouchedRef.current = touched;
    onTouchChangeRef.current?.(touched);
  }, []);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
      if (isTouchedRef.current) {
        isTouchedRef.current = false;
        onTouchChangeRef.current?.(false);
      }
    };
  }, []);

  const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const angleDeg = -135 + normalized * 270;

  const clampAndStep = useCallback(
    (raw: number) => {
      let next = Math.max(min, Math.min(max, raw));
      if (centerDetent) {
        const mid = (min + max) / 2;
        if (Math.abs(next - mid) < (max - min) * 0.025) {
          next = mid;
        }
      }
      if (step) {
        next = Math.round(next / step) * step;
      }
      return Number(next.toFixed(4));
    },
    [min, max, step, centerDetent]
  );

  const clearPendingClickTimer = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  };

  const openInlineEditor = useCallback(
    (seed: string | null = null) => {
      if (disabled) return;
      clearPendingClickTimer();
      setEditSeed(seed);
      setEditing(true);
    },
    [disabled]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || editing) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if synthetic event without pointer capture
    }
    draggingRef.current = true;
    movedRef.current = false;
    setDragging(true);
    notifyTouch(true);
    startXRef.current = e.clientX;
    startYRef.current = e.clientY;
    startValRef.current = value;
    lastEmittedRef.current = value;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || disabled) return;
    const dy = startYRef.current - e.clientY;
    const dx = e.clientX - startXRef.current;
    if (!movedRef.current && Math.hypot(dx, dy) < 3) {
      return;
    }
    movedRef.current = true;
    const travel = dy + dx * 0.75;
    const sensitivity = e.shiftKey ? 320 : 145;
    const delta = (travel / sensitivity) * (max - min);
    const nextVal = clampAndStep(startValRef.current + delta);
    if (nextVal !== lastEmittedRef.current) {
      lastEmittedRef.current = nextVal;
      onChange(nextVal);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const wasMoved = movedRef.current;
    draggingRef.current = false;
    setDragging(false);
    notifyTouch(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (!wasMoved && !disabled && e.button === 0) {
      if (e.detail >= 2) {
        clearPendingClickTimer();
      } else {
        clearPendingClickTimer();
        clickTimerRef.current = window.setTimeout(() => {
          clickTimerRef.current = null;
          setEditSeed(null);
          setEditing(true);
        }, 185);
      }
    }
  };

  const latestWheelPropsRef = useRef({ disabled, value, min, max, clampAndStep, onChange });
  latestWheelPropsRef.current = { disabled, value, min, max, clampAndStep, onChange };

  useEffect(() => {
    const el = sliderRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      const p = latestWheelPropsRef.current;
      if (p.disabled) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const inc = (p.max - p.min) * (e.shiftKey ? 0.01 : 0.04);
      const nextVal = p.clampAndStep(p.value + dir * inc);
      if (nextVal !== p.value) {
        p.onChange(nextVal);
      }
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const inc = (max - min) * 0.04;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(clampAndStep(value + inc));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(clampAndStep(value - inc));
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      openInlineEditor(null);
    } else if (/^[0-9+\-.,]$/.test(e.key) || (centerDetent && /^[clrCLR]$/.test(e.key))) {
      e.preventDefault();
      openInlineEditor(e.key);
    }
  };

  const outerPx = size === 'xs' ? 29 : size === 'sm' ? 37 : size === 'xl' ? 60 : 45;
  const capPx = size === 'xs' ? 25 : size === 'sm' ? 32 : size === 'xl' ? 52 : 39;
  const padW = size === 'xs' ? 7 : size === 'xl' ? 14 : 12;
  const padH = size === 'xs' ? 3 : size === 'xl' ? 10 : 8;
  const displayVal = formatValue ? formatValue(value) : value.toFixed(1);
  const pointerIsLight =
    capColor === 'dark' ||
    capColor === 'blue' ||
    capColor === 'navy' ||
    capColor === 'dark-blue' ||
    capColor === 'red' ||
    capColor === 'dark-orange' ||
    capColor === 'grey' ||
    capColor === 'green';
  const resolvedTickStroke =
    tickColor ?? (darkPanel ? 'var(--case-ink-muted)' : 'var(--case-knob-tick)');

  return (
    <div className={`relative flex flex-col items-center select-none group ${disabled ? 'opacity-45' : ''}`}>
      <div
        className="relative flex items-center justify-center"
        style={{ width: outerPx + padW, height: outerPx + padH }}
      >
        <KnobTicksSvg
          width={outerPx + padW}
          height={outerPx + padH}
          centerDetent={centerDetent}
          stroke={resolvedTickStroke}
        />

        <div
          ref={sliderRef}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-disabled={disabled}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
          onDoubleClick={() => {
            clearPendingClickTimer();
            if (!disabled) onChange(defaultValue);
          }}
          title={`${label}: ${displayVal} (Clic para escribir · Doble clic para restablecer)`}
          style={{
            width: outerPx,
            height: outerPx,
            backgroundColor: 'var(--case-knob-ring)',
            backgroundImage:
              'radial-gradient(circle at 36% 28%, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.02) 48%, rgba(0, 0, 0, 0.48) 100%), repeating-conic-gradient(from 0deg, rgba(255, 255, 255, 0.08) 0deg 9deg, rgba(0, 0, 0, 0.36) 9deg 18deg)',
            borderColor: 'var(--case-knob-stroke)',
            boxShadow:
              '0 3px 6px rgba(0, 0, 0, 0.68), 0 1px 2px rgba(0, 0, 0, 0.8), inset 0 1px 0 rgba(255, 255, 255, 0.18)',
          }}
          className={`relative flex items-center justify-center rounded-full border touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--case-accent)] ${
            disabled ? 'cursor-not-allowed' : 'cursor-ns-resize'
          }`}
        >
          <div
            style={{
              width: capPx,
              height: capPx,
              transform: `rotate(${angleDeg}deg)`,
              willChange: 'transform',
              backgroundColor: CAP_VAR_BG[capColor],
              backgroundImage:
                'linear-gradient(155deg, rgba(255, 255, 255, 0.24) 0%, rgba(255, 255, 255, 0.03) 48%, rgba(0, 0, 0, 0.28) 100%)',
              borderColor: 'rgba(0, 0, 0, 0.58)',
              boxShadow:
                '0 1px 3px rgba(0, 0, 0, 0.55), inset 0 1px 1px rgba(255, 255, 255, 0.32)',
            }}
            className="relative rounded-full border"
          >
            <div
              style={{
                backgroundColor: pointerColor ?? (pointerIsLight ? '#ffffff' : '#141414'),
                boxShadow: pointerColor || pointerIsLight
                  ? '0 0 2px rgba(0, 0, 0, 0.72)'
                  : '0 0 1px rgba(255, 255, 255, 0.35)',
              }}
              className={`absolute left-1/2 top-[1.5px] -translate-x-1/2 w-[2.5px] ${
                size === 'xs' ? 'h-[10px]' : size === 'xl' ? 'h-[16px]' : 'h-[12px]'
              } rounded-full`}
            />
          </div>
        </div>

        {editing ? (
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-40">
            <InlineNumericValue
              value={value}
              min={min}
              max={max}
              ariaLabel={label}
              displayText={displayVal}
              formatEditValue={formatEditValue}
              parseEditValue={parseValue}
              disabled={disabled}
              editing={editing}
              onEditingChange={(next) => {
                setEditing(next);
                if (!next) setEditSeed(null);
              }}
              initialSeed={editSeed}
              renderDisplayButton={false}
              inputClassName="w-[54px] text-[10px] py-0.5 shadow-lg"
              onCommit={(nextVal) => onChange(Number(nextVal.toFixed(4)))}
            />
          </div>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openInlineEditor(null);
            }}
            style={{
              backgroundColor: 'var(--case-well)',
              color: 'var(--case-accent)',
              borderColor: 'var(--case-border)',
            }}
            className={`absolute -top-5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-[2px] text-[10px] font-mono tabular-nums border whitespace-nowrap z-30 transition-opacity duration-100 ${
              dragging
                ? 'opacity-100 pointer-events-none'
                : disabled
                ? 'opacity-0 pointer-events-none'
                : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto cursor-text'
            }`}
            title="Clic para escribir valor"
          >
            {displayVal}
          </button>
        )}
      </div>

      <span
        style={{ color: darkPanel ? 'var(--case-ink)' : 'var(--case-face-ink)' }}
        className={`${
          size === 'xs' ? 'mt-0 text-[8px]' : 'mt-0.5 text-[9.5px]'
        } font-display font-bold tracking-[0.04em] uppercase leading-none whitespace-nowrap`}
      >
        {label}
      </span>
    </div>
  );
});
