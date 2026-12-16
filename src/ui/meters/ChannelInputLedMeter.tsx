import React, { useEffect, useState } from 'react';
import {
  formatMeterDb,
  StageMeterTelemetry,
  zeroVuRelativePeakToDbfs,
} from '../../dsp/metering/ChannelMeter';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';

export interface InputLedSegmentDef {
  id: string;
  scaleLabel?: string;
  thresholdDb: number;
  litColor: string;
  dimColor: string;
  isClip?: boolean;
}

/**
 * Escala LED vertical calibrada para nivel INPUT (pre-fader / pre-EQ / pre-grabación):
 *  - 0 VU nominal (-20.0 dBFS pico interno) corresponde al LED verde `-20`
 *  - +20 dB de headroom hasta 0 dBFS / saturación (`CLIP`)
 */
export const INPUT_LED_SEGMENTS: ReadonlyArray<InputLedSegmentDef> = [
  {
    id: 'clip',
    scaleLabel: 'OL',
    thresholdDb: -0.2,
    litColor: 'var(--case-danger)',
    dimColor: 'rgba(217, 54, 43, 0.22)',
    isClip: true,
  },
  {
    id: '-3',
    thresholdDb: -3.05,
    litColor: 'var(--case-vu-red)',
    dimColor: 'rgba(191, 38, 27, 0.20)',
  },
  {
    id: '-6',
    scaleLabel: '-6',
    thresholdDb: -6.05,
    litColor: 'var(--case-accent)',
    dimColor: 'rgba(224, 122, 31, 0.20)',
  },
  {
    id: '-10',
    thresholdDb: -10,
    litColor: 'var(--case-accent)',
    dimColor: 'rgba(224, 122, 31, 0.18)',
  },
  {
    id: '-14',
    thresholdDb: -14,
    litColor: 'var(--case-accent-2)',
    dimColor: 'rgba(217, 155, 38, 0.18)',
  },
  {
    id: '-20',
    scaleLabel: '0VU',
    thresholdDb: -20,
    litColor: 'var(--case-ok)',
    dimColor: 'rgba(37, 133, 75, 0.22)',
  },
  {
    id: '-26',
    thresholdDb: -26,
    litColor: 'var(--case-ok)',
    dimColor: 'rgba(37, 133, 75, 0.18)',
  },
  {
    id: '-32',
    thresholdDb: -32,
    litColor: 'var(--case-ok)',
    dimColor: 'rgba(37, 133, 75, 0.16)',
  },
  {
    id: '-40',
    scaleLabel: '-40',
    thresholdDb: -40,
    litColor: 'var(--case-ok)',
    dimColor: 'rgba(37, 133, 75, 0.15)',
  },
  {
    id: 'sig',
    thresholdDb: -54,
    litColor: 'var(--case-ok)',
    dimColor: 'rgba(37, 133, 75, 0.14)',
  },
];

export interface ComputedLedMeterState {
  instantDb: number;
  peakDb: number;
  clipLit: boolean;
  highestPeakIdx: number;
  segments: Array<{
    id: string;
    lit: boolean;
    peakHold: boolean;
    litColor: string;
    dimColor: string;
    scaleLabel?: string;
    isClip?: boolean;
  }>;
}

export function computeLedMeterState(
  meter: StageMeterTelemetry,
  fallbackSignalLevel = 0
): ComputedLedMeterState {
  const fallbackRatio =
    fallbackSignalLevel > 0 ? fallbackSignalLevel / NOMINAL_0VU_INTERNAL : 0;
  const effectiveInstant = Math.max(meter.instant, fallbackRatio);
  const effectivePeak = Math.max(meter.peak, fallbackRatio);

  const instantDb = zeroVuRelativePeakToDbfs(effectiveInstant);
  const peakDb = zeroVuRelativePeakToDbfs(effectivePeak);
  const clipLit = Boolean(meter.clip || (Number.isFinite(peakDb) && peakDb >= -0.2));

  let highestPeakIdx = -1;
  if (Number.isFinite(peakDb)) {
    for (let i = 0; i < INPUT_LED_SEGMENTS.length; i++) {
      const seg = INPUT_LED_SEGMENTS[i];
      if (seg.isClip) {
        if (clipLit) {
          highestPeakIdx = i;
          break;
        }
      } else if (peakDb >= seg.thresholdDb) {
        highestPeakIdx = i;
        break;
      }
    }
  } else if (clipLit) {
    highestPeakIdx = 0;
  }

  const segments = INPUT_LED_SEGMENTS.map((seg, i) => {
    const lit = seg.isClip
      ? clipLit
      : Number.isFinite(instantDb) && instantDb >= seg.thresholdDb;
    const peakHold = !lit && highestPeakIdx === i;
    return {
      id: seg.id,
      lit,
      peakHold,
      litColor: seg.litColor,
      dimColor: seg.dimColor,
      scaleLabel: seg.scaleLabel,
      isClip: seg.isClip,
    };
  });

  return {
    instantDb,
    peakDb,
    clipLit,
    highestPeakIdx,
    segments,
  };
}

function computeInputLedVisualSignature(
  meter: StageMeterTelemetry,
  fallbackSignalLevel: number
): string {
  const computed = computeLedMeterState(meter, fallbackSignalLevel);
  let litMask = 0;
  for (let i = 0; i < computed.segments.length; i++) {
    if (computed.segments[i].lit) litMask |= 1 << i;
  }
  const instQ =
    Number.isFinite(computed.instantDb) && computed.instantDb > -59.5
      ? computed.instantDb.toFixed(1)
      : '-inf';
  return `${litMask}|${computed.highestPeakIdx}|${computed.clipLit ? 1 : 0}|${instQ}`;
}

const ChannelInputScaleLabels = React.memo<{
  segments: ComputedLedMeterState['segments'];
  clipLit: boolean;
}>(({ segments, clipLit }) => (
  <div className="flex-1 min-w-0 flex flex-col justify-between py-[0.5px]">
    {segments.map((seg) => (
      <span
        key={seg.id}
        style={{
          color: seg.isClip
            ? clipLit
              ? 'var(--case-danger)'
              : 'rgba(217, 54, 43, 0.85)'
            : seg.lit || seg.peakHold
              ? 'var(--case-well-ink)'
              : 'var(--case-well-muted)',
        }}
        className={`block flex-1 text-[5.5px] font-mono leading-none flex items-center whitespace-nowrap ${
          seg.isClip || seg.id === '-20' ? 'font-bold' : ''
        }`}
      >
        {seg.scaleLabel ?? ''}
      </span>
    ))}
  </div>
));

export interface ChannelInputLedMeterProps {
  channelNumber: number;
  initialMeter: StageMeterTelemetry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  subscribeChannelInputSignal?: (
    channelIndex: number,
    cb: (level: number) => void
  ) => () => void;
  enableFallbackSignal?: boolean;
  fallbackSignalLevel?: number;
  sourceLabel?: string;
  darkPanel?: boolean;
}

export const ChannelInputLedMeter: React.FC<ChannelInputLedMeterProps> = React.memo(({
  channelNumber,
  initialMeter,
  subscribeLiveTelemetry,
  subscribeChannelInputSignal,
  enableFallbackSignal = true,
  fallbackSignalLevel = 0,
  sourceLabel,
  darkPanel = false,
}) => {
  const [meter, setMeter] = useState<StageMeterTelemetry>(initialMeter);
  const [liveFallbackSignal, setLiveFallbackSignal] = useState<number>(
    enableFallbackSignal ? fallbackSignalLevel : 0
  );
  const meterRef = React.useRef(meter);
  meterRef.current = meter;
  const fallbackRef = React.useRef(liveFallbackSignal);
  fallbackRef.current = liveFallbackSignal;
  const enableFallbackRef = React.useRef(enableFallbackSignal);
  enableFallbackRef.current = enableFallbackSignal;

  useEffect(() => {
    meterRef.current = initialMeter;
    setMeter(initialMeter);
  }, [
    initialMeter.instant,
    initialMeter.vu,
    initialMeter.peak,
    initialMeter.clip,
  ]);

  useEffect(() => {
    const nextFallback = enableFallbackSignal ? fallbackSignalLevel : 0;
    fallbackRef.current = nextFallback;
    setLiveFallbackSignal(nextFallback);
  }, [enableFallbackSignal, fallbackSignalLevel]);

  useEffect(() => {
    if (!subscribeChannelInputSignal || !enableFallbackSignal) {
      if (!enableFallbackSignal && fallbackRef.current !== 0) {
        fallbackRef.current = 0;
        setLiveFallbackSignal(0);
      }
      return;
    }
    const idx = channelNumber - 1;
    return subscribeChannelInputSignal(idx, (level) => {
      if (fallbackRef.current === level) return;
      const prevSig = computeInputLedVisualSignature(meterRef.current, fallbackRef.current);
      const nextSig = computeInputLedVisualSignature(meterRef.current, level);
      if (prevSig === nextSig) return;
      fallbackRef.current = level;
      setLiveFallbackSignal(level);
    });
  }, [subscribeChannelInputSignal, enableFallbackSignal, channelNumber]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    const idx = channelNumber - 1;
    return subscribeLiveTelemetry((live) => {
      const next = live.telemetry.channelMeters[idx]?.input;
      if (!next) return;
      const prev = meterRef.current;
      if (
        prev.instant === next.instant &&
        prev.peak === next.peak &&
        prev.clip === next.clip
      ) {
        return;
      }
      const fb = enableFallbackRef.current ? fallbackRef.current : 0;
      if (
        computeInputLedVisualSignature(prev, fb) ===
        computeInputLedVisualSignature(next, fb)
      ) {
        return;
      }
      const cloned = { ...next };
      meterRef.current = cloned;
      setMeter(cloned);
    });
  }, [subscribeLiveTelemetry, channelNumber]);

  const computed = computeLedMeterState(meter, enableFallbackSignal ? liveFallbackSignal : 0);
  const ariaValueNow = Number.isFinite(computed.instantDb)
    ? Math.max(-60, Math.min(0, Number(computed.instantDb.toFixed(1))))
    : -60;
  const readoutText = computed.clipLit
    ? 'CLIP'
    : Number.isFinite(computed.instantDb) && computed.instantDb > -59.5
      ? formatMeterDb(computed.instantDb)
      : '-∞';

  return (
    <div
      role="meter"
      data-testid={`channel-${channelNumber}-input-led-meter`}
      data-clip={computed.clipLit ? 'true' : 'false'}
      data-source={sourceLabel ?? ''}
      aria-label={`Medidor LED INPUT canal ${channelNumber}${sourceLabel ? ` (${sourceLabel})` : ''}`}
      aria-valuemin={-60}
      aria-valuemax={0}
      aria-valuenow={ariaValueNow}
      title={`CH ${channelNumber} INPUT LED${sourceLabel ? ` · Fuente: ${sourceLabel}` : ''}\nInst: ${formatMeterDb(computed.instantDb)} dBFS · Pico: ${formatMeterDb(computed.peakDb)} dBFS${computed.clipLit ? ' · CLIP' : ''}\n(Etapa INPUT independiente de RECORD)`}
      className="flex flex-col items-center select-none shrink-0 w-[34px]"
    >
      <div
        style={{
          backgroundColor: 'var(--case-well)',
          borderColor: computed.clipLit ? 'var(--case-danger)' : 'var(--case-border)',
          contain: 'layout style paint',
        }}
        className="w-full h-[110px] rounded-[3px] border p-[2px] flex items-stretch gap-[2px]"
      >
        {/* Barra vertical de 10 LEDs INPUT */}
        <div className="w-[10px] flex flex-col justify-between gap-[1.5px] py-[1px]">
          {computed.segments.map((seg) => {
            const active = seg.lit || seg.peakHold;
            return (
              <span
                key={seg.id}
                data-led-id={seg.id}
                data-lit={active ? 'true' : 'false'}
                style={{
                  backgroundColor: active ? seg.litColor : seg.dimColor,
                  boxShadow: active ? `0 0 4px ${seg.litColor}` : undefined,
                  opacity: seg.peakHold && !seg.lit ? 0.85 : 1,
                }}
                className="block w-full flex-1 rounded-[1px]"
              />
            );
          })}
        </div>

        {/* Escala visual clara dBFS / 0VU / CLIP */}
        <ChannelInputScaleLabels segments={computed.segments} clipLit={computed.clipLit} />
      </div>

      {/* Lectura compacta alineada con el fader */}
      <div className="flex flex-col items-center mt-0">
        <span
          style={{
            color: computed.clipLit
              ? 'var(--case-danger)'
              : darkPanel
                ? '#94a3b8'
                : 'var(--case-face-ink-muted)',
          }}
          className={`text-[8px] font-mono tabular-nums leading-none mb-0.5 ${
            computed.clipLit ? 'font-bold' : ''
          }`}
        >
          {readoutText}
        </span>
        <span
          style={{ color: darkPanel ? '#f1f5f9' : 'var(--case-face-ink)' }}
          className="text-[8px] font-display font-bold tracking-[0.06em] uppercase leading-none whitespace-nowrap"
        >
          INPUT
        </span>
      </div>
    </div>
  );
});
