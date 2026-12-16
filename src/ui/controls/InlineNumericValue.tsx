import React, { useEffect, useRef, useState } from 'react';

export function parseBasicNumericInput(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;

  const kiloMatch = trimmed.match(/^([+-]?\d+(?:\.\d+)?)\s*k(?:hz)?$/i);
  if (kiloMatch) {
    const n = Number(kiloMatch[1]);
    return Number.isFinite(n) ? n * 1000 : null;
  }

  const cleaned = trimmed
    .replace(/\s*(dbfs|db|khz|hz|ms|s|vu|°|:1|×|x|%)\s*$/i, '')
    .trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function parsePercentToUnit(raw: string): number | null {
  const n = parseBasicNumericInput(raw);
  if (n === null) return null;
  return n / 100;
}

export function formatPanEditValue(val: number): string {
  if (Math.abs(val) < 0.04) return 'C';
  const scaled = Number((Math.abs(val) * 10).toFixed(1));
  return val < 0 ? `L${scaled}` : `R${scaled}`;
}

export function formatPanDisplayText(val: number): string {
  if (Math.abs(val) < 0.04) return 'C';
  return val < 0 ? `L${Math.round(-val * 10)}` : `R${Math.round(val * 10)}`;
}

export function parsePanInput(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  if (/^(c|center|centro)$/i.test(trimmed)) return 0;

  const sideMatch = trimmed.match(/^([lr])\s*([+-]?\d+(?:\.\d+)?)$/i);
  if (sideMatch) {
    const side = sideMatch[1].toUpperCase();
    const mag = Number(sideMatch[2]);
    if (!Number.isFinite(mag)) return null;
    const norm = Math.max(-1, Math.min(1, mag / 10));
    return side === 'L' ? -Math.abs(norm) : Math.abs(norm);
  }

  const n = parseBasicNumericInput(trimmed);
  if (n === null) return null;
  return Math.max(-1, Math.min(1, n / 10));
}

export function formatFaderDbEditValue(val: number): string {
  if (val <= 0.01) return '-∞';
  return (36 * Math.log10(val / 0.7)).toFixed(1);
}

export function parseFaderDbInput(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  if (/^(?:-?∞|-?inf|-?oo)$/i.test(trimmed)) return 0;
  const db = parseBasicNumericInput(trimmed);
  if (db === null) return null;
  if (db <= -60) return 0;
  return Math.max(0, Math.min(1, 0.7 * Math.pow(10, db / 36)));
}

export function formatFaderScaleEditValue(val: number): string {
  return Number((val * 10).toFixed(2)).toString();
}

export function parseFaderScaleInput(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  if (/^(?:-?∞|-?inf|-?oo)$/i.test(trimmed)) return 0;
  if (/db$/i.test(trimmed)) {
    return parseFaderDbInput(trimmed);
  }
  const n = parseBasicNumericInput(trimmed);
  if (n === null) return null;
  return Math.max(0, Math.min(1, n / 10));
}

export function clampNumericValue(val: number, min: number, max: number): number {
  return Number(Math.max(min, Math.min(max, val)).toFixed(4));
}

export interface InlineNumericValueProps {
  value: number;
  min: number;
  max: number;
  ariaLabel: string;
  displayText: string;
  formatEditValue?: (value: number) => string;
  parseEditValue?: (raw: string) => number | null;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  style?: React.CSSProperties;
  title?: string;
  dataTestId?: string;
  onCommit: (nextValue: number) => void;
  /** Controlled editing mode for components like RotaryKnob / LinearFader */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  initialSeed?: string | null;
  renderDisplayButton?: boolean;
}

export const InlineNumericValue: React.FC<InlineNumericValueProps> = ({
  value,
  min,
  max,
  ariaLabel,
  displayText,
  formatEditValue,
  parseEditValue = parseBasicNumericInput,
  disabled = false,
  className = '',
  inputClassName = '',
  style,
  title = 'Clic para escribir valor con el teclado',
  dataTestId,
  onCommit,
  editing: controlledEditing,
  onEditingChange,
  initialSeed = null,
  renderDisplayButton = true,
}) => {
  const [internalEditing, setInternalEditing] = useState(false);
  const isEditing = controlledEditing !== undefined ? controlledEditing : internalEditing;

  const setEditing = (next: boolean) => {
    if (controlledEditing === undefined) {
      setInternalEditing(next);
    }
    onEditingChange?.(next);
  };

  const getInitialText = () =>
    initialSeed !== null && initialSeed !== undefined
      ? initialSeed
      : formatEditValue
      ? formatEditValue(value)
      : String(Number(value.toFixed(4)));

  const [draft, setDraft] = useState<string>(getInitialText);
  const inputRef = useRef<HTMLInputElement>(null);
  const closedRef = useRef(false);

  useEffect(() => {
    if (!isEditing) return;
    closedRef.current = false;
    setDraft(getInitialText());
    const el = inputRef.current;
    if (el) {
      el.focus();
      if (initialSeed !== null && initialSeed !== undefined) {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      } else {
        el.select();
      }
    }
  }, [isEditing, initialSeed]);

  const cancel = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    setEditing(false);
  };

  const commit = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    const parsed = parseEditValue(draft);
    setEditing(false);
    if (parsed !== null && Number.isFinite(parsed)) {
      const clamped = clampNumericValue(parsed, min, max);
      if (Math.abs(clamped - value) > 1e-6) {
        onCommit(clamped);
      }
    }
  };

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        aria-label={`Editar ${ariaLabel}`}
        data-testid={dataTestId ? `${dataTestId}-input` : undefined}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={commit}
        style={{
          backgroundColor: 'var(--case-well)',
          color: 'var(--case-accent)',
          borderColor: 'var(--case-accent)',
        }}
        className={`font-mono tabular-nums text-center border rounded-[2px] outline-none px-1 py-0 leading-tight ${
          inputClassName || 'w-14 text-[10px]'
        }`}
      />
    );
  }

  if (!renderDisplayButton) {
    return null;
  }

  return (
    <button
      type="button"
      disabled={disabled}
      data-testid={dataTestId}
      aria-label={`${ariaLabel}: ${displayText}. Clic para editar`}
      title={disabled ? undefined : title}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!disabled) {
          setEditing(true);
        }
      }}
      style={style}
      className={`font-mono tabular-nums transition-colors rounded-[2px] ${
        disabled
          ? 'cursor-default'
          : 'cursor-text hover:underline decoration-dotted underline-offset-2'
      } ${className}`}
    >
      {displayText}
    </button>
  );
};
