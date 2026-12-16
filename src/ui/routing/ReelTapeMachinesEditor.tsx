import React, { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_REEL_TAPE_PARAMS,
  REEL_TAPE_FORMULATIONS,
  REEL_TAPE_MACHINES,
} from '../../dsp/effects/ReelTapeMachinesProcessor';
import {
  copyStageMeterTelemetry,
  createIdleStageMeterTelemetry,
  StageMeterTelemetry,
  stageMeterTelemetryEqual,
} from '../../dsp/metering/ChannelMeter';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import {
  REEL_TAPE_MAX_GROUPS,
  REEL_TAPE_PROCESSOR_TYPE,
} from '../../routing/ReelTapeGroupManager';
import { ProcessorRackSlotConfig } from '../../routing/UniversalRoutingTypes';
import {
  InlineNumericValue,
  parseBasicNumericInput,
  parsePercentToUnit,
} from '../controls/InlineNumericValue';
import { VuMeter } from '../meters/VuMeter';

export interface ReelTapeMachinesEditorProps {
  slot: ProcessorRackSlotConfig;
  routeKind: 'insert' | 'parallel-fx';
  allProcessorSlots?: readonly ProcessorRackSlotConfig[];
  initialMeter?: StageMeterTelemetry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onInspectSlot?: (slotId: string | null) => void;
  onUpdateSlotParams: (
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ) => void;
}

function getNumParam(slot: ProcessorRackSlotConfig, key: keyof typeof DEFAULT_REEL_TAPE_PARAMS): number {
  const v = slot.params[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_REEL_TAPE_PARAMS[key];
}

function formatDbSigned(val: number, decimals = 1): string {
  const fixed = val.toFixed(decimals);
  return val > 0 ? `+${fixed} dB` : `${fixed} dB`;
}

export const ReelTapeMachinesEditor: React.FC<ReelTapeMachinesEditorProps> = React.memo(({
  slot,
  routeKind,
  allProcessorSlots,
  initialMeter,
  subscribeLiveTelemetry,
  onInspectSlot,
  onUpdateSlotParams,
}) => {
  const [vuMeter, setVuMeter] = useState<StageMeterTelemetry>(() =>
    initialMeter ? { ...initialMeter } : createIdleStageMeterTelemetry()
  );

  useEffect(() => {
    onInspectSlot?.(slot.id);
    return () => {
      onInspectSlot?.(null);
    };
  }, [onInspectSlot, slot.id]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const incoming = live.telemetry.reelTapeMeter;
      setVuMeter((prev) => {
        if (stageMeterTelemetryEqual(prev, incoming)) return prev;
        const next = createIdleStageMeterTelemetry();
        copyStageMeterTelemetry(next, incoming);
        return next;
      });
    });
  }, [subscribeLiveTelemetry]);

  const machineIdx = getNumParam(slot, 'machine') >= 0.5 ? 1 : 0;
  const tapeIdx = getNumParam(slot, 'tapeType') >= 0.5 ? 1 : 0;
  const speedIdx = getNumParam(slot, 'speed') >= 0.5 ? 1 : 0;
  const biasIdx = Math.max(0, Math.min(2, Math.round(getNumParam(slot, 'bias'))));
  const calTypeIdx = getNumParam(slot, 'calibrationType') >= 0.5 ? 1 : 0;
  const ballisticsIdx = Math.max(0, Math.min(2, Math.round(getNumParam(slot, 'vuBallistics'))));
  const groupId = Math.max(
    0,
    Math.min(REEL_TAPE_MAX_GROUPS, Math.round(getNumParam(slot, 'groupId')))
  );

  const inputGainDb = getNumParam(slot, 'inputGainDb');
  const outputGainDb = getNumParam(slot, 'outputGainDb');
  const ioLink = getNumParam(slot, 'ioLink') >= 0.5;
  const calibrationDb = getNumParam(slot, 'calibrationDb');
  const bassAlignmentDb = getNumParam(slot, 'bassAlignmentDb');
  const wowFlutterPct = getNumParam(slot, 'wowFlutterPct');
  const noiseReductionDb = getNumParam(slot, 'noiseReductionDb');
  const hissAutomute = getNumParam(slot, 'hissAutomute') >= 0.5;
  const mixVal = Math.max(
    0,
    Math.min(1, slot.params.mix ?? (routeKind === 'parallel-fx' ? 1 : DEFAULT_REEL_TAPE_PARAMS.mix))
  );

  const machineSpec = REEL_TAPE_MACHINES[machineIdx];
  const formulationSpec = REEL_TAPE_FORMULATIONS[tapeIdx];
  const wetPct = Math.round(mixVal * 100);
  const dryPct = Math.max(0, 100 - wetPct);

  const groupMemberCounts = useMemo(() => {
    const counts = new Map<number, number>();
    if (!allProcessorSlots) return counts;
    for (let i = 0; i < allProcessorSlots.length; i++) {
      const s = allProcessorSlots[i];
      if (s.processorType !== REEL_TAPE_PROCESSOR_TYPE) continue;
      const g = Math.max(
        0,
        Math.min(REEL_TAPE_MAX_GROUPS, Math.round(s.params.groupId ?? 0))
      );
      if (g >= 1 && g <= REEL_TAPE_MAX_GROUPS) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return counts;
  }, [allProcessorSlots]);

  const segBtnClass = (active: boolean) =>
    `${
      active
        ? 'border-[1.5px] rounded-[3px] font-bold'
        : 'case-drawn-btn font-semibold'
    } px-2 py-1 text-[10px] font-mono cursor-pointer transition-colors whitespace-nowrap`;

  const segBtnStyle = (active: boolean): React.CSSProperties | undefined =>
    active
      ? {
          backgroundColor: 'var(--case-accent)',
          color: 'var(--case-accent-ink)',
          borderColor: 'var(--case-border)',
        }
      : undefined;

  const ballisticsTag = ballisticsIdx === 0 ? 'FAST' : ballisticsIdx === 2 ? 'SLOW' : 'MID';

  return (
    <div className="flex flex-col gap-2.5" data-testid="reel-tape-machines-editor">
      {/* Top Transport Identity & Live Studer VU Header */}
      <div className="case-panel p-2.5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex flex-col gap-2 min-w-0 flex-1">
          {/* Active Machine Identity Banner */}
          <div
            style={{
              backgroundColor: 'var(--case-well)',
              borderColor: 'var(--case-border)',
            }}
            className="rounded-[4px] border px-2.5 py-1.5 flex flex-col gap-0.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span
                style={{ color: 'var(--case-accent)' }}
                className="text-[10px] font-display font-bold tracking-wider uppercase"
                data-testid="reel-tape-machine-badge"
              >
                {machineSpec.role.toUpperCase()} · {machineSpec.name}
              </span>
              <span
                style={{ color: 'var(--case-accent-2)' }}
                className="text-[9.5px] font-mono font-bold"
                data-testid="reel-tape-formulation-badge"
              >
                {formulationSpec.id} · {formulationSpec.operatingClass}
              </span>
            </div>
            <div
              style={{ color: 'var(--case-well-muted)' }}
              className="text-[9.5px] font-mono truncate"
            >
              {machineSpec.formatLabel} · {speedIdx === 0 ? '15 ips' : '30 ips'} · {calTypeIdx === 0 ? 'NAB' : 'CCIR'} · {formulationSpec.coercivityOe} Oe / {formulationSpec.oxideThicknessUm} µm
            </div>
          </div>

          {/* Machine / Formulation / Speed / EQ Selectors */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {/* Machine Class */}
            <div className="flex flex-col gap-1">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-display font-bold tracking-wider uppercase"
              >
                Máquina Studer
              </span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="reel-tape-machine-a827"
                  aria-pressed={machineIdx === 0}
                  onClick={() => onUpdateSlotParams(slot.id, { machine: 0 })}
                  style={segBtnStyle(machineIdx === 0)}
                  className={segBtnClass(machineIdx === 0)}
                  title="Studer A827 · Multitrack 2 pulgadas / 16 pistas"
                >
                  A827 2&quot; 16T
                </button>
                <button
                  type="button"
                  data-testid="reel-tape-machine-a80rc"
                  aria-pressed={machineIdx === 1}
                  onClick={() => onUpdateSlotParams(slot.id, { machine: 1 })}
                  style={segBtnStyle(machineIdx === 1)}
                  className={segBtnClass(machineIdx === 1)}
                  title="Studer A80 RC-2-1/2 pulgadas · Mastering 2 pistas"
                >
                  A80 RC ½&quot; 2T
                </button>
              </div>
            </div>

            {/* Formulation */}
            <div className="flex flex-col gap-1">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-display font-bold tracking-wider uppercase"
              >
                Formulación Cinta
              </span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="reel-tape-formulation-fg456"
                  aria-pressed={tapeIdx === 0}
                  onClick={() => onUpdateSlotParams(slot.id, { tapeType: 0 })}
                  style={segBtnStyle(tapeIdx === 0)}
                  className={segBtnClass(tapeIdx === 0)}
                  title="FG456 (ref. Ampex/Quantegy 456 Grand Master)"
                >
                  FG456 (+6)
                </button>
                <button
                  type="button"
                  data-testid="reel-tape-formulation-fg9"
                  aria-pressed={tapeIdx === 1}
                  onClick={() => onUpdateSlotParams(slot.id, { tapeType: 1 })}
                  style={segBtnStyle(tapeIdx === 1)}
                  className={segBtnClass(tapeIdx === 1)}
                  title="FG9 (ref. Quantegy GP9 alto headroom)"
                >
                  FG9 (+9)
                </button>
              </div>
            </div>

            {/* Speed & Calibration Type */}
            <div className="flex flex-col gap-1">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-display font-bold tracking-wider uppercase"
              >
                Velocidad &amp; Curva EQ
              </span>
              <div className="grid grid-cols-4 gap-1">
                <button
                  type="button"
                  data-testid="reel-tape-speed-15"
                  aria-pressed={speedIdx === 0}
                  onClick={() => onUpdateSlotParams(slot.id, { speed: 0 })}
                  style={segBtnStyle(speedIdx === 0)}
                  className={segBtnClass(speedIdx === 0)}
                >
                  15 ips
                </button>
                <button
                  type="button"
                  data-testid="reel-tape-speed-30"
                  aria-pressed={speedIdx === 1}
                  onClick={() => onUpdateSlotParams(slot.id, { speed: 1 })}
                  style={segBtnStyle(speedIdx === 1)}
                  className={segBtnClass(speedIdx === 1)}
                >
                  30 ips
                </button>
                <button
                  type="button"
                  data-testid="reel-tape-caltype-nab"
                  aria-pressed={calTypeIdx === 0}
                  onClick={() => onUpdateSlotParams(slot.id, { calibrationType: 0 })}
                  style={segBtnStyle(calTypeIdx === 0)}
                  className={segBtnClass(calTypeIdx === 0)}
                >
                  NAB
                </button>
                <button
                  type="button"
                  data-testid="reel-tape-caltype-ccir"
                  aria-pressed={calTypeIdx === 1}
                  onClick={() => onUpdateSlotParams(slot.id, { calibrationType: 1 })}
                  style={segBtnStyle(calTypeIdx === 1)}
                  className={segBtnClass(calTypeIdx === 1)}
                >
                  CCIR
                </button>
              </div>
            </div>

            {/* Bias */}
            <div className="flex flex-col gap-1">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-display font-bold tracking-wider uppercase"
              >
                Bias Electromagnético
              </span>
              <div className="grid grid-cols-3 gap-1">
                {(['LOW', 'NORMAL', 'HIGH'] as const).map((lbl, idx) => (
                  <button
                    key={lbl}
                    type="button"
                    data-testid={`reel-tape-bias-${idx}`}
                    aria-pressed={biasIdx === idx}
                    onClick={() => onUpdateSlotParams(slot.id, { bias: idx })}
                    style={segBtnStyle(biasIdx === idx)}
                    className={segBtnClass(biasIdx === idx)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Visual Analog VU Meter + Ballistics */}
        <div
          style={{
            backgroundColor: 'var(--case-panel-2)',
            borderColor: 'var(--case-border)',
          }}
          className="rounded-[4px] border p-2 flex flex-col items-center gap-1.5 shrink-0"
        >
          <VuMeter
            label="FLUCT. VU"
            stageTag={ballisticsTag}
            level={vuMeter.vu}
            peakLevel={vuMeter.peak}
            peak={vuMeter.clip}
            showNumericReadout
          />
          <div className="grid grid-cols-3 gap-1 w-full">
            {(['FAST', 'MID', 'SLOW'] as const).map((lbl, idx) => (
              <button
                key={lbl}
                type="button"
                data-testid={`reel-tape-ballistics-${idx}`}
                aria-pressed={ballisticsIdx === idx}
                onClick={() => onUpdateSlotParams(slot.id, { vuBallistics: idx })}
                style={segBtnStyle(ballisticsIdx === idx)}
                className={`${segBtnClass(ballisticsIdx === idx)} !px-1 !py-0.5 text-[8.5px]`}
                title={`Balística visual VU ${lbl} (no altera el audio)`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Gain Staging + I/O Link + Dry/Wet Mix */}
      <div className="case-panel p-2.5 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[9.5px] font-display font-bold tracking-wider uppercase"
          >
            Calibración de Nivel &amp; Mezcla
          </span>
          <button
            type="button"
            data-testid="reel-tape-iolink-btn"
            aria-pressed={ioLink}
            onClick={() => onUpdateSlotParams(slot.id, { ioLink: ioLink ? 0 : 1 })}
            style={
              ioLink
                ? {
                    backgroundColor: 'var(--case-accent-2)',
                    color: 'var(--case-accent-2-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`${
              ioLink ? 'border-[1.5px] rounded-[3px] font-bold' : 'case-drawn-btn font-semibold'
            } px-2 py-0.5 text-[9.5px] font-mono cursor-pointer`}
            title="Enlaza Input y Output inversamente para compensar sonoridad"
          >
            {ioLink ? 'I/O LINK: ON' : 'I/O LINK: OFF'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-2">
          {/* Input Gain */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono">
              <span className="font-semibold">Input Gain</span>
              <InlineNumericValue
                value={inputGainDb}
                min={-24}
                max={24}
                ariaLabel="CASE Reel Tape Input Gain"
                dataTestId="reel-tape-input-value"
                displayText={formatDbSigned(inputGainDb)}
                formatEditValue={(v) => Number(v.toFixed(2)).toString()}
                parseEditValue={parseBasicNumericInput}
                style={{ color: 'var(--case-accent)' }}
                className="font-bold text-[10.5px]"
                inputClassName="w-14 text-[10.5px]"
                onCommit={(nextVal) => onUpdateSlotParams(slot.id, { inputGainDb: nextVal })}
              />
            </div>
            <input
              type="range"
              aria-label="Input Gain dB"
              data-testid="reel-tape-input-slider"
              min={-24}
              max={24}
              step={0.25}
              value={inputGainDb}
              onChange={(e) =>
                onUpdateSlotParams(slot.id, { inputGainDb: Number(e.target.value) })
              }
              className="case-range w-full h-1.5 cursor-pointer"
            />
          </div>

          {/* Output Gain */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono">
              <span className="font-semibold">Output Gain</span>
              <InlineNumericValue
                value={outputGainDb}
                min={-24}
                max={24}
                ariaLabel="CASE Reel Tape Output Gain"
                dataTestId="reel-tape-output-value"
                displayText={formatDbSigned(outputGainDb)}
                formatEditValue={(v) => Number(v.toFixed(2)).toString()}
                parseEditValue={parseBasicNumericInput}
                style={{ color: 'var(--case-accent)' }}
                className="font-bold text-[10.5px]"
                inputClassName="w-14 text-[10.5px]"
                onCommit={(nextVal) => onUpdateSlotParams(slot.id, { outputGainDb: nextVal })}
              />
            </div>
            <input
              type="range"
              aria-label="Output Gain dB"
              data-testid="reel-tape-output-slider"
              min={-24}
              max={24}
              step={0.25}
              value={outputGainDb}
              onChange={(e) =>
                onUpdateSlotParams(slot.id, { outputGainDb: Number(e.target.value) })
              }
              className="case-range w-full h-1.5 cursor-pointer"
            />
          </div>

          {/* Mix WET / DRY */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono">
              <span className="font-semibold">Mezcla WET/DRY</span>
              <InlineNumericValue
                value={mixVal}
                min={0}
                max={1}
                ariaLabel="CASE Reel Tape Balance WET"
                dataTestId="fx-editor-wetdry-value"
                displayText={routeKind === 'insert' ? `${wetPct}% · ${dryPct}%` : `WET ${wetPct}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseEditValue={parsePercentToUnit}
                style={{ color: 'var(--case-accent)' }}
                className="font-bold text-[10.5px]"
                inputClassName="w-14 text-[10.5px]"
                onCommit={(nextMix) => onUpdateSlotParams(slot.id, { mix: nextMix })}
              />
            </div>
            <input
              type="range"
              aria-label="CASE Reel Tape Machines WET/DRY"
              data-testid="fx-editor-wetdry-slider"
              min={0}
              max={1}
              step={0.02}
              value={mixVal}
              onChange={(e) => onUpdateSlotParams(slot.id, { mix: Number(e.target.value) })}
              className="case-range w-full h-1.5 cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* Tape Alignment, Transport Flutter & Noise Reduction */}
      <div className="case-panel p-2.5 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[9.5px] font-display font-bold tracking-wider uppercase"
          >
            Ajustes de Cabezal, Transporte y Ruido
          </span>
          <button
            type="button"
            data-testid="reel-tape-automute-btn"
            aria-pressed={hissAutomute}
            onClick={() =>
              onUpdateSlotParams(slot.id, { hissAutomute: hissAutomute ? 0 : 1 })
            }
            style={
              hissAutomute
                ? {
                    backgroundColor: 'var(--case-ok)',
                    color: 'var(--case-ok-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`${
              hissAutomute ? 'border-[1.5px] rounded-[3px] font-bold' : 'case-drawn-btn font-semibold'
            } px-2 py-0.5 text-[9.5px] font-mono cursor-pointer`}
            title="Atenúa suavemente el soplido de cinta solo durante silencios (independiente por instancia)"
          >
            {hissAutomute ? 'HISS AUTOMUTE: ON' : 'HISS AUTOMUTE: OFF'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5">
          {/* Calibration dB */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono">
              <span className="font-semibold">Calibración (0 VU ref)</span>
              <InlineNumericValue
                value={calibrationDb}
                min={-24}
                max={-12}
                ariaLabel="Calibración 0 VU dBFS"
                dataTestId="reel-tape-calibration-value"
                displayText={`${calibrationDb.toFixed(1)} dB`}
                formatEditValue={(v) => Number(v.toFixed(1)).toString()}
                parseEditValue={parseBasicNumericInput}
                style={{ color: 'var(--case-accent)' }}
                className="font-bold text-[10.5px]"
                inputClassName="w-14 text-[10.5px]"
                onCommit={(nextVal) =>
                  onUpdateSlotParams(slot.id, { calibrationDb: nextVal })
                }
              />
            </div>
            <input
              type="range"
              aria-label="Calibración 0 VU dB"
              data-testid="reel-tape-calibration-slider"
              min={-24}
              max={-12}
              step={0.5}
              value={calibrationDb}
              onChange={(e) =>
                onUpdateSlotParams(slot.id, { calibrationDb: Number(e.target.value) })
              }
              className="case-range w-full h-1.5 cursor-pointer"
            />
          </div>

          {/* Bass Alignment */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono">
              <span className="font-semibold">Bass Alignment</span>
              <InlineNumericValue
                value={bassAlignmentDb}
                min={-6}
                max={6}
                ariaLabel="Bass Alignment dB"
                dataTestId="reel-tape-bass-value"
                displayText={formatDbSigned(bassAlignmentDb, 2)}
                formatEditValue={(v) => Number(v.toFixed(2)).toString()}
                parseEditValue={parseBasicNumericInput}
                style={{ color: 'var(--case-accent)' }}
                className="font-bold text-[10.5px]"
                inputClassName="w-14 text-[10.5px]"
                onCommit={(nextVal) =>
                  onUpdateSlotParams(slot.id, { bassAlignmentDb: nextVal })
                }
              />
            </div>
            <input
              type="range"
              aria-label="Bass Alignment dB"
              data-testid="reel-tape-bass-slider"
              min={-6}
              max={6}
              step={0.25}
              value={bassAlignmentDb}
              onChange={(e) =>
                onUpdateSlotParams(slot.id, { bassAlignmentDb: Number(e.target.value) })
              }
              className="case-range w-full h-1.5 cursor-pointer"
            />
          </div>

          {/* Wow & Flutter */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono">
              <span className="font-semibold">Wow &amp; Flutter</span>
              <InlineNumericValue
                value={wowFlutterPct}
                min={0}
                max={100}
                ariaLabel="Wow y Flutter porcentaje"
                dataTestId="reel-tape-wow-value"
                displayText={`${Math.round(wowFlutterPct)}%`}
                formatEditValue={(v) => String(Math.round(v))}
                parseEditValue={parseBasicNumericInput}
                style={{ color: 'var(--case-accent)' }}
                className="font-bold text-[10.5px]"
                inputClassName="w-14 text-[10.5px]"
                onCommit={(nextVal) =>
                  onUpdateSlotParams(slot.id, { wowFlutterPct: nextVal })
                }
              />
            </div>
            <input
              type="range"
              aria-label="Wow & Flutter porcentaje"
              data-testid="reel-tape-wow-slider"
              min={0}
              max={100}
              step={1}
              value={wowFlutterPct}
              onChange={(e) =>
                onUpdateSlotParams(slot.id, { wowFlutterPct: Number(e.target.value) })
              }
              className="case-range w-full h-1.5 cursor-pointer"
            />
          </div>

          {/* Noise Reduction */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono">
              <span className="font-semibold">Noise Reduction</span>
              <InlineNumericValue
                value={noiseReductionDb}
                min={-80}
                max={0}
                ariaLabel="Noise Reduction dB"
                dataTestId="reel-tape-nr-value"
                displayText={
                  noiseReductionDb <= -79.5 ? 'SILENCIADO' : `${Math.round(noiseReductionDb)} dB`
                }
                formatEditValue={(v) => String(Math.round(v))}
                parseEditValue={parseBasicNumericInput}
                style={{ color: 'var(--case-accent)' }}
                className="font-bold text-[10.5px]"
                inputClassName="w-14 text-[10.5px]"
                onCommit={(nextVal) =>
                  onUpdateSlotParams(slot.id, { noiseReductionDb: nextVal })
                }
              />
            </div>
            <input
              type="range"
              aria-label="Noise Reduction dB"
              data-testid="reel-tape-nr-slider"
              min={-80}
              max={0}
              step={1}
              value={noiseReductionDb}
              onChange={(e) =>
                onUpdateSlotParams(slot.id, { noiseReductionDb: Number(e.target.value) })
              }
              className="case-range w-full h-1.5 cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* VTM-Style 8-Group Linking Bar */}
      <div className="case-panel p-2.5 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[9.5px] font-display font-bold tracking-wider uppercase"
          >
            Grupos de Enlace (VTM 1–8)
          </span>
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[9px] font-mono"
          >
            {groupId === 0
              ? 'Instancia independiente'
              : `Enlazada al Grupo ${groupId} (Mix, Bypass, Automute y VU son locales)`}
          </span>
        </div>
        <div className="grid grid-cols-9 gap-1">
          <button
            type="button"
            data-testid="reel-tape-group-0"
            aria-pressed={groupId === 0}
            onClick={() => onUpdateSlotParams(slot.id, { groupId: 0 })}
            style={segBtnStyle(groupId === 0)}
            className={`${segBtnClass(groupId === 0)} !px-1`}
          >
            Indep.
          </button>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((g) => {
            const count = groupMemberCounts.get(g) ?? 0;
            const active = groupId === g;
            return (
              <button
                key={g}
                type="button"
                data-testid={`reel-tape-group-${g}`}
                aria-pressed={active}
                onClick={() => onUpdateSlotParams(slot.id, { groupId: g })}
                style={segBtnStyle(active)}
                className={`${segBtnClass(active)} !px-1 flex items-center justify-center gap-0.5`}
                title={
                  count > 0
                    ? `Grupo ${g} (${count} ${count === 1 ? 'instancia' : 'instancias'})`
                    : `Grupo ${g} (vacío)`
                }
              >
                <span>G{g}</span>
                {count > 0 && !active && (
                  <span
                    style={{ color: 'var(--case-accent)' }}
                    className="text-[8px] font-bold"
                  >
                    ·{count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
});
