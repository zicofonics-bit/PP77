import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatFaderScaleEditValue,
  InlineNumericValue,
  parseFaderScaleInput,
} from './InlineNumericValue';

interface LinearFaderProps {
  label: string;
  value: number; // 0 to 1
  defaultValue?: number;
  variant?: 'channel' | 'master' | 'x15';
  compact?: boolean;
  onChange: (value: number) => void;
  onTouchChange?: (touched: boolean) => void;
}

const SCALE_MARKS = [
  { pos: 1.0, text: '10', major: true },
  { pos: 0.85, text: '8', major: false },
  { pos: 0.7, text: '7', major: true, unity: true },
  { pos: 0.5, text: '5', major: true },
  { pos: 0.3, text: '3', major: false },
  { pos: 0.15, text: '1', major: false },
  { pos: 0.0, text: '0', major: true },
];

const X15_SCALE_MARKS = [
  { pos: 1.0, text: '10', major: true, unityZone: false },
  { pos: 0.9, text: '9', major: false, unityZone: false },
  { pos: 0.8, text: '8', major: true, unityZone: true },
  { pos: 0.7, text: '7', major: true, unityZone: true },
  { pos: 0.6, text: '6', major: false, unityZone: false },
  { pos: 0.5, text: '5', major: true, unityZone: false },
  { pos: 0.4, text: '4', major: false, unityZone: false },
  { pos: 0.3, text: '3', major: false, unityZone: false },
  { pos: 0.2, text: '2', major: false, unityZone: false },
  { pos: 0.1, text: '1', major: false, unityZone: false },
  { pos: 0.0, text: '0', major: true, unityZone: false },
];

const LinearFaderScaleOverlay = React.memo<{
  isX15: boolean;
  compact: boolean;
  mutedText: string;
}>(({ isX15, compact, mutedText }) =>
  isX15 ? (
    <>
      {/* X-15 dense white 7-8 unity tick block flanking the slot */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 -translate-x-1/2 w-[36px]"
        style={{
          bottom: '70%',
          height: '10%',
          backgroundImage:
            'repeating-linear-gradient(0deg, rgba(241, 237, 228, 0.72) 0px, rgba(241, 237, 228, 0.72) 1px, transparent 1px, transparent 2.5px)',
          opacity: 0.6,
        }}
      />
      {X15_SCALE_MARKS.map((m) => (
        <div
          key={m.text}
          className="pointer-events-none absolute left-0 right-0 flex items-center justify-between px-0.5"
          style={{ bottom: `calc(${m.pos * 100}% - 4px)` }}
        >
          <div className="flex items-center gap-[3px]">
            <span
              style={{ color: '#e6e2d8' }}
              className={`text-[7.5px] font-mono tabular-nums leading-none ${
                m.major ? 'font-bold' : ''
              }`}
            >
              {m.text}
            </span>
            <span
              style={{ backgroundColor: '#e6e2d8' }}
              className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'}`}
            />
          </div>
          <div className="flex items-center gap-[3px]">
            <span
              style={{ backgroundColor: '#e6e2d8' }}
              className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'}`}
            />
            <span
              style={{ color: '#e6e2d8' }}
              className={`text-[7.5px] font-mono tabular-nums leading-none ${
                m.major ? 'font-bold' : ''
              }`}
            >
              {m.text}
            </span>
          </div>
        </div>
      ))}
    </>
  ) : (
    <>
      <div
        className="absolute left-1/2 -translate-x-1/2 w-10 pointer-events-none"
        style={{
          bottom: '64%',
          height: '12%',
          backgroundColor: 'var(--case-accent)',
          opacity: 0.16,
        }}
      />

      {SCALE_MARKS.map((m) => (
        <div
          key={m.text}
          className={`pointer-events-none absolute left-0 right-0 flex items-center justify-between ${
            compact ? 'px-0.5' : 'px-1'
          }`}
          style={{ bottom: `calc(${m.pos * 100}% - 5px)` }}
        >
          <div className="flex items-center gap-1">
            <span
              style={{ color: m.unity ? 'var(--case-accent)' : mutedText }}
              className={`text-[9px] font-mono tabular-nums leading-none ${
                m.unity ? 'font-bold' : ''
              }`}
            >
              {m.text}
            </span>
            <span
              style={{ backgroundColor: m.unity ? 'var(--case-accent)' : mutedText }}
              className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'}`}
            />
          </div>
          <span
            style={{ backgroundColor: m.unity ? 'var(--case-accent)' : mutedText }}
            className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'}`}
          />
        </div>
      ))}
    </>
  )
);

export const LinearFader: React.FC<LinearFaderProps> = React.memo(({
  label,
  value,
  defaultValue = 0,
  variant = 'channel',
  compact = false,
  onChange,
  onTouchChange,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRectRef = useRef<DOMRect | null>(null);
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const clickTimerRef = useRef<number | null>(null);
  const isTouchedRef = useRef(false);
  const onTouchChangeRef = useRef(onTouchChange);
  onTouchChangeRef.current = onTouchChange;
  const [dragging, setDragging] = useState(false);
  const [faderEditing, setFaderEditing] = useState(false);
  const [faderEditSeed, setFaderEditSeed] = useState<string | null>(null);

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

  const clearPendingClickTimer = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  };

  const openFaderEditor = useCallback((seed: string | null = null) => {
    clearPendingClickTimer();
    setFaderEditSeed(seed);
    setFaderEditing(true);
  }, []);

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current;
    const rect = dragRectRef.current ?? el?.getBoundingClientRect() ?? null;
    if (!rect) return;
    const usableHeight = Math.max(1, rect.height);
    const raw = 1 - (clientY - rect.top) / usableHeight;
    const clamped = Math.max(0, Math.min(1, raw));
    const snapped = Math.abs(clamped - 0.7) < 0.018 ? 0.7 : clamped;
    onChange(Number(snapped.toFixed(3)));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (faderEditing) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if synthetic event without pointer capture
    }
    draggingRef.current = true;
    dragRectRef.current = trackRef.current?.getBoundingClientRect() ?? null;
    movedRef.current = false;
    startXRef.current = e.clientX;
    startYRef.current = e.clientY;
    setDragging(true);
    notifyTouch(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const dx = e.clientX - startXRef.current;
    const dy = e.clientY - startYRef.current;
    if (!movedRef.current && Math.hypot(dx, dy) < 3) {
      return;
    }
    movedRef.current = true;
    updateFromClientY(e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const wasMoved = movedRef.current;
    draggingRef.current = false;
    dragRectRef.current = null;
    setDragging(false);
    notifyTouch(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (!wasMoved && e.button === 0) {
      if (e.detail >= 2) {
        clearPendingClickTimer();
      } else {
        clearPendingClickTimer();
        clickTimerRef.current = window.setTimeout(() => {
          clickTimerRef.current = null;
          setFaderEditSeed(null);
          setFaderEditing(true);
        }, 185);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(Math.min(1, Number((value + 0.03).toFixed(3))));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(Math.max(0, Number((value - 0.03).toFixed(3))));
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      openFaderEditor(null);
    } else if (/^[0-9+\-.,]$/.test(e.key)) {
      e.preventDefault();
      openFaderEditor(e.key);
    }
  };

  const isMaster = variant === 'master';
  const isX15 = variant === 'x15';
  const scaleText = (value * 10).toFixed(1);
  const dbText =
    value <= 0.01
      ? '-∞ dB'
      : `${(20 * Math.log10(Math.pow(value / 0.7, 1.8))).toFixed(1)} dB`;
  const primaryText = isMaster ? 'var(--case-ink)' : 'var(--case-face-ink)';
  const mutedText = isMaster ? 'var(--case-ink-muted)' : 'var(--case-face-ink-muted)';
  const carrierTranslateY = ((1 - value) * 100).toFixed(3);
  const capTopPx = isX15 ? (compact ? -11 : -8) : (compact ? -12 : -15);

  return (
    <div className="flex flex-col items-center select-none w-full">
      <div
        className={`relative flex items-center justify-center w-full ${
          compact ? 'h-[114px] px-0.5' : 'h-[148px] px-1'
        }`}
      >
        <div
          className={`relative w-full flex items-center justify-center ${
            compact ? 'h-[98px]' : 'h-[126px]'
          }`}
        >
          <LinearFaderScaleOverlay isX15={isX15} compact={compact} mutedText={mutedText} />

          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={10}
            aria-valuenow={Number((value * 10).toFixed(1))}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onKeyDown={handleKeyDown}
            onDoubleClick={() => {
              clearPendingClickTimer();
              onChange(defaultValue);
            }}
            title={`${label}: ${scaleText} (${dbText}) — Clic para escribir (0 a 10) · Doble clic para restablecer`}
            className={`relative w-10 h-full flex items-center justify-center touch-none cursor-ns-resize focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--case-accent)] rounded ${
              dragging ? 'ring-1 ring-[var(--case-accent)]/50' : ''
            }`}
          >
            <div
              style={{
                backgroundColor: 'var(--case-fader-slot)',
                borderColor: isX15 ? '#020203' : 'var(--case-border)',
                boxShadow: isX15 ? 'inset 0 2px 4px rgba(0,0,0,0.95)' : undefined,
              }}
              className={`${isX15 ? 'w-[6px]' : 'w-[5px]'} h-full rounded-full border`}
            />

            <div
              style={{
                transform: `translate3d(0, ${carrierTranslateY}%, 0)`,
                willChange: 'transform',
              }}
              className="pointer-events-none absolute inset-0"
            >
              {isX15 ? (
                <div
                  style={{
                    top: capTopPx,
                    background:
                      'linear-gradient(180deg, #2d3038 0%, #1a1c21 20%, #14161a 44%, #101114 56%, #1a1c21 82%, #111216 100%)',
                    borderColor: '#040507',
                    boxShadow:
                      '0 3px 6px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 -1px 0 rgba(255, 255, 255, 0.06)',
                  }}
                  className="absolute left-1/2 -translate-x-1/2 w-[32px] h-[22px] rounded-[2px] border flex flex-col items-center justify-between py-[2px] pointer-events-none"
                >
                  {/* Upper & lower molded tactile grip ribs */}
                  <div
                    className="w-[26px] h-[4px] opacity-65"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(180deg, rgba(255,255,255,0.22) 0px, rgba(255,255,255,0.22) 1px, rgba(0,0,0,0.65) 1px, rgba(0,0,0,0.65) 2px)',
                    }}
                  />
                  {/* Recessed central yellow X-15 level line */}
                  <div className="w-full h-[5px] bg-[#0a0b0e] border-y border-black/60 flex items-center justify-center">
                    <div
                      style={{
                        backgroundColor: '#f5c71a',
                        boxShadow: '0 0 2px rgba(245, 199, 26, 0.45)',
                      }}
                      className="w-[26px] h-[2px] rounded-[0.5px]"
                    />
                  </div>
                  <div
                    className="w-[26px] h-[4px] opacity-65"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(180deg, rgba(255,255,255,0.22) 0px, rgba(255,255,255,0.22) 1px, rgba(0,0,0,0.65) 1px, rgba(0,0,0,0.65) 2px)',
                    }}
                  />
                </div>
              ) : (
                <div
                  style={{
                    top: capTopPx,
                    backgroundColor: isMaster ? 'var(--case-fader-cap-master)' : 'var(--case-fader-cap)',
                    borderColor: 'rgba(0, 0, 0, 0.55)',
                    boxShadow: '0 2px 5px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.35)',
                  }}
                  className={`absolute left-1/2 -translate-x-1/2 ${
                    compact ? 'w-[28px] h-[24px]' : 'w-[30px] h-[30px]'
                  } rounded-[3px] border flex items-center justify-center pointer-events-none`}
                >
                  <div
                    style={{
                      borderColor: 'rgba(0, 0, 0, 0.25)',
                    }}
                    className={`w-full ${compact ? 'h-[7px]' : 'h-[8px]'} border-y flex items-center justify-center`}
                  >
                    <div
                      style={{
                        backgroundColor: isMaster
                          ? 'var(--case-fader-line-master)'
                          : 'var(--case-fader-line)',
                      }}
                      className={compact ? 'w-5 h-[2px]' : 'w-4 h-[2px]'}
                    />
                  </div>
                </div>
              )}
            </div>

            {faderEditing && (
              <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-40">
                <InlineNumericValue
                  value={value}
                  min={0}
                  max={1}
                  ariaLabel={`${label} (0 a 10)`}
                  displayText={scaleText}
                  formatEditValue={formatFaderScaleEditValue}
                  parseEditValue={parseFaderScaleInput}
                  editing={faderEditing}
                  onEditingChange={(next) => {
                    setFaderEditing(next);
                    if (!next) setFaderEditSeed(null);
                  }}
                  initialSeed={faderEditSeed}
                  renderDisplayButton={false}
                  inputClassName="w-[54px] text-[10px] py-0.5 shadow-lg"
                  onCommit={(nextVal) => onChange(Number(nextVal.toFixed(3)))}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className={`flex flex-col items-center ${compact ? 'mt-0' : 'mt-0.5'}`}>
        <InlineNumericValue
          value={value}
          min={0}
          max={1}
          ariaLabel={`${label} (0 a 10)`}
          displayText={scaleText}
          formatEditValue={formatFaderScaleEditValue}
          parseEditValue={parseFaderScaleInput}
          style={{ color: isMaster ? 'var(--case-accent)' : mutedText }}
          className={`${compact ? 'text-[8.5px]' : 'text-[10px]'} leading-none mb-0.5 px-0.5`}
          inputClassName={compact ? 'w-12 text-[8.5px] mb-0.5' : 'w-14 text-[10px] mb-0.5'}
          title={`Clic para escribir valor (0 a 10) · ${dbText}`}
          onCommit={(nextVal) => onChange(Number(nextVal.toFixed(3)))}
        />
        <span
          style={{ color: primaryText }}
          className={`${compact ? 'text-[8.5px]' : 'text-[10px]'} font-display font-bold tracking-[0.08em] uppercase leading-none whitespace-nowrap`}
        >
          {label}
        </span>
      </div>
    </div>
  );
});
