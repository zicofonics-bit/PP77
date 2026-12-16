import React from 'react';
import {
  formatMeterDb,
  vuRatioToVuDb,
  zeroVuRelativePeakToDbfs,
} from '../../dsp/metering/ChannelMeter';

export interface VuMeterProps {
  label: string;
  level: number; // 0..2.0+ (1.0 = 0 VU nominal)
  peak: boolean;
  compact?: boolean;
  /** Proporción ancha estilo Fostex 250 (4 vúmetros protagonistas en puente superior) */
  wide?: boolean;
  /** Nivel pico normalizado a 0 VU (1.0 = pico 0.1) para marcador opcional en el arco */
  peakLevel?: number;
  /** Etiqueta de etapa dentro del cristal (ej. IN, REC, PB) */
  stageTag?: string;
  /** Mostrar lectura numérica compacta (VU / Peak dBFS) bajo la etiqueta */
  showNumericReadout?: boolean;
}

const VU_TICKS = [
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

/**
 * Mapeo calibrado por tramos dB -> ángulo de aguja alineado con las marcas reales:
 *   -20 VU (0.1000) -> -42°
 *   -10 VU (0.3162) -> -24°
 *    -5 VU (0.5623) ->  -8°
 *    -3 VU (0.7079) ->  +6°
 *     0 VU (1.0000) -> +18°
 *    +3 VU (1.4125) -> +36°
 *    +6 VU (1.9953) -> +44° (tope mecánico derecho)
 */
const DB_ANGLE_BREAKPOINTS: ReadonlyArray<readonly [number, number]> = [
  [-60, -45],
  [-40, -44],
  [-20, -42],
  [-10, -24],
  [-5, -8],
  [-3, 6],
  [0, 18],
  [3, 36],
  [6, 44],
];

export function vuLinearToNeedleAngle(level: number): number {
  if (!(level > 0) || !Number.isFinite(level)) return -45;
  const db = vuRatioToVuDb(level);
  if (!Number.isFinite(db) || db <= DB_ANGLE_BREAKPOINTS[0][0]) {
    return -45;
  }
  const last = DB_ANGLE_BREAKPOINTS[DB_ANGLE_BREAKPOINTS.length - 1];
  if (db >= last[0]) {
    return last[1];
  }
  for (let i = 0; i < DB_ANGLE_BREAKPOINTS.length - 1; i++) {
    const [db0, ang0] = DB_ANGLE_BREAKPOINTS[i];
    const [db1, ang1] = DB_ANGLE_BREAKPOINTS[i + 1];
    if (db <= db1) {
      const t = (db - db0) / (db1 - db0);
      return ang0 + (ang1 - ang0) * t;
    }
  }
  return last[1];
}

/**
 * Posición normalizada 0..1 sobre la barra horizontal analógica (-40 VU .. +6 VU).
 */
export function vuLinearToBarFraction(level: number): number {
  if (!(level > 0) || !Number.isFinite(level)) return 0;
  const angle = vuLinearToNeedleAngle(level);
  return Math.max(0, Math.min(1, (angle + 45) / (44 + 45)));
}

const VuDialStaticBackground: React.FC<{ stageTag?: string }> = React.memo(({ stageTag }) => (
  <>
    <path
      d="M 18 54 A 56 56 0 0 1 78 24"
      fill="none"
      stroke="var(--case-vu-ink)"
      strokeWidth="2"
      strokeLinecap="round"
    />
    <path
      d="M 78 24 A 56 56 0 0 1 102 36"
      fill="none"
      stroke="var(--case-vu-red)"
      strokeWidth="3"
      strokeLinecap="round"
    />

    {VU_TICKS.map((t) => (
      <g key={t.label}>
        <line
          x1={t.x1}
          y1={t.y1}
          x2={t.x2}
          y2={t.y2}
          stroke={t.red ? 'var(--case-vu-red)' : 'var(--case-vu-ink)'}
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
          fill={t.red ? 'var(--case-vu-red)' : 'var(--case-vu-ink)'}
        >
          {t.label}
        </text>
      </g>
    ))}

    <text
      x="60"
      y="52"
      textAnchor="middle"
      fontSize="10"
      fontWeight="700"
      fontFamily="Chakra Petch, sans-serif"
      fill="var(--case-vu-ink)"
      opacity="0.85"
    >
      VU
    </text>

    {stageTag && (
      <text
        x="11"
        y="67"
        textAnchor="start"
        fontSize="7.5"
        fontWeight="700"
        fontFamily="JetBrains Mono, monospace"
        fill="var(--case-vu-ink)"
        opacity="0.72"
      >
        {stageTag}
      </text>
    )}
  </>
));

const VuDialPivotCap: React.FC = React.memo(() => (
  <>
    <circle cx="60" cy="74" r="8.5" fill="var(--case-vu-frame)" stroke="var(--case-border)" strokeWidth="1" />
    <circle cx="60" cy="74" r="3.5" fill="var(--case-vu-bg)" />
  </>
));

export const VuMeter: React.FC<VuMeterProps> = React.memo(({
  label,
  level,
  peak,
  compact = false,
  wide = false,
  peakLevel,
  stageTag,
  showNumericReadout = false,
}) => {
  const angle = vuLinearToNeedleAngle(level);
  const peakMarkerAngle =
    peakLevel !== undefined && peakLevel > 0.002 ? vuLinearToNeedleAngle(peakLevel) : null;
  const peakMarkerRad =
    peakMarkerAngle !== null ? ((peakMarkerAngle - 90) * Math.PI) / 180 : null;
  const vuDb = vuRatioToVuDb(level);
  const peakDbfs =
    peakLevel !== undefined ? zeroVuRelativePeakToDbfs(peakLevel) : zeroVuRelativePeakToDbfs(level);
  const sizeClass = wide ? 'w-[106px]' : compact ? 'w-[84px]' : 'w-[114px]';
  const boxSizeClass = wide ? 'w-[106px] h-[56px]' : compact ? 'w-[84px] h-[50px]' : 'w-[114px] h-[74px]';

  return (
    <div
      className={`flex flex-col items-center select-none shrink-0 ${sizeClass}`}
    >
      <div
        style={{
          backgroundColor: 'var(--case-vu-frame)',
          borderColor: 'var(--case-border)',
          contain: 'layout style',
        }}
        className={`relative rounded-[4px] p-[2px] border-[1.5px] ${boxSizeClass}`}
      >
        <div
          style={{ contain: 'layout style paint' }}
          className="relative w-full h-full rounded-[2px] vu-glass overflow-hidden"
        >
          <svg viewBox="0 0 120 76" className="w-full h-full">
            <VuDialStaticBackground stageTag={stageTag} />

            {peakMarkerRad !== null && (
              <circle
                cx={(60 + Math.cos(peakMarkerRad) * 54).toFixed(2)}
                cy={(74 + Math.sin(peakMarkerRad) * 54).toFixed(2)}
                r="2.1"
                fill="var(--case-vu-red)"
                opacity="0.9"
              />
            )}

            <g
              transform={`rotate(${angle.toFixed(2)}, 60, 74)`}
              style={{
                transition: 'transform 55ms linear',
                willChange: 'transform',
              }}
            >
              <line
                x1="60"
                y1="74"
                x2="60"
                y2="16"
                stroke="var(--case-vu-ink)"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </g>

            <VuDialPivotCap />
          </svg>

          <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
            <span
              style={{ color: 'var(--case-vu-red)' }}
              className="text-[7px] font-mono font-bold tracking-tighter"
            >
              PEAK
            </span>
            <span
              style={{
                backgroundColor: peak ? 'var(--case-vu-red)' : 'transparent',
                borderColor: 'var(--case-vu-red)',
              }}
              className="w-2 h-2 rounded-full border-[1.5px]"
            />
          </div>
        </div>
      </div>

      <span
        style={{ color: 'var(--case-ink)' }}
        className="mt-0.5 max-w-full truncate text-[9.5px] font-display font-bold tracking-[0.08em] uppercase whitespace-nowrap leading-none"
      >
        {label}
      </span>

      {showNumericReadout && (
        <span
          style={{ color: 'var(--case-ink-muted)' }}
          className="w-full text-center text-[6.5px] font-mono tabular-nums whitespace-nowrap overflow-hidden text-ellipsis leading-tight"
          title={`${formatMeterDb(vuDb)} VU · PK ${formatMeterDb(peakDbfs)} dBFS`}
        >
          {formatMeterDb(vuDb)}VU·PK{formatMeterDb(peakDbfs)}
        </span>
      )}
    </div>
  );
});
