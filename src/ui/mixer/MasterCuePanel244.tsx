import React, { useEffect, useMemo, useRef } from 'react';
import {
  getProcessorDescriptor,
  getStereoMasterCatalog,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import type { StageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import { FostexPhonesSource, MonitoringMode } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  ProcessorRackSlotConfig,
  UniversalReturnChannelConfig,
} from '../../routing/UniversalRoutingTypes';
import {
  InlineNumericValue,
  parsePercentToUnit,
} from '../controls/InlineNumericValue';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { MasterOutputLedMeter } from '../meters/MasterOutputLedMeter';

interface MasterCuePanel244Props {
  monitoringMode: MonitoringMode;
  masterFader: number;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  auxIn1Level?: number;
  auxIn2Level?: number;
  fostexPhonesSource?: FostexPhonesSource;
  hardwareConfig?: PortastudioHardwareConfig;
  masterMeters?: readonly [StageMeterTelemetry, StageMeterTelemetry];
  masterPreFaderMeters?: readonly [StageMeterTelemetry, StageMeterTelemetry];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  masterFxA?: ProcessorRackSlotConfig | null;
  masterFxB?: ProcessorRackSlotConfig | null;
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
    retId: 'return-1' | 'return-2',
    patch: { volume?: number; mute?: boolean; pan?: number; solo?: boolean }
  ) => void;
  masterInsertSlots?: readonly ProcessorRackSlotConfig[];
  masterInsertChainBypassed?: boolean;
  onSelectMasterInsertProcessor?: (
    slotId: string,
    processorType: UniversalProcessorType
  ) => void;
  onToggleMasterInsertBypass?: (slotId: string) => void;
  onEditMasterInsertSlot?: (slotId: string, slotIndex: number) => void;
  onToggleMasterChainBypass?: () => void;
  onChangeMonitoringMode: (mode: MonitoringMode) => void;
  onChangeMasterFader: (value: number) => void;
  onChangeAuxReturnGain: (value: number) => void;
  onToggleAuxLoopback: (enabled: boolean) => void;
  onChangePhonesLevel: (value: number) => void;
  onChangeFostexAuxInLevels?: (auxIn1: number, auxIn2: number) => void;
  onChangeFostexPhonesSource?: (source: FostexPhonesSource) => void;
  onAutomationTouch?: (target: string, touched: boolean) => void;
}

const FOSTEX_PHONES_OPTIONS: ReadonlyArray<{ value: FostexPhonesSource; label: string }> = [
  { value: 'monmix', label: 'MONMIX' },
  { value: 'bus-1', label: 'BUS 1' },
  { value: 'bus-2', label: 'BUS 2' },
  { value: 'bus-3', label: 'BUS 3' },
  { value: 'bus-4', label: 'BUS 4' },
  { value: 'off', label: 'OFF' },
];

const MONITOR_MODES: Array<{ value: MonitoringMode; label: string }> = [
  { value: 'remix', label: 'REMIX' },
  { value: 'aux', label: 'AUX' },
];

const STEREO_CATEGORY_LABELS: Array<{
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

const MASTERING_CATEGORY_LABELS: Array<{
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

export const MasterCuePanel244: React.FC<MasterCuePanel244Props> = React.memo(({
  monitoringMode,
  masterFader,
  auxReturnGain,
  auxLoopback,
  phonesLevel,
  auxIn1Level = 1,
  auxIn2Level = 1,
  fostexPhonesSource = 'monmix',
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  masterMeters,
  masterPreFaderMeters,
  subscribeLiveTelemetry,
  masterFxA = null,
  masterFxB = null,
  masterFxASlots,
  masterFxBSlots,
  masterFxABusChainBypassed = false,
  masterFxBBusChainBypassed = false,
  masterFxAReturn = null,
  masterFxBReturn = null,
  onChangeMasterFxProcessor,
  onToggleMasterFxBypass,
  onEditMasterFx,
  onUpdateMasterFxReturn,
  masterInsertSlots,
  masterInsertChainBypassed = false,
  onSelectMasterInsertProcessor,
  onToggleMasterInsertBypass,
  onEditMasterInsertSlot,
  onToggleMasterChainBypass,
  onChangeMonitoringMode,
  onChangeMasterFader,
  onChangeAuxReturnGain,
  onToggleAuxLoopback,
  onChangePhonesLevel,
  onChangeFostexAuxInLevels,
  onChangeFostexPhonesSource,
  onAutomationTouch,
}) => {
  const activeTouchTargetRef = useRef<string | null>(null);
  const onAutomationTouchRef = useRef(onAutomationTouch);
  onAutomationTouchRef.current = onAutomationTouch;

  const beginTouch = (target: string) => {
    if (activeTouchTargetRef.current && activeTouchTargetRef.current !== target) {
      onAutomationTouchRef.current?.(activeTouchTargetRef.current, false);
    }
    activeTouchTargetRef.current = target;
    onAutomationTouchRef.current?.(target, true);
  };

  const endTouch = () => {
    if (activeTouchTargetRef.current) {
      const target = activeTouchTargetRef.current;
      activeTouchTargetRef.current = null;
      onAutomationTouchRef.current?.(target, false);
    }
  };

  useEffect(() => {
    return () => {
      if (activeTouchTargetRef.current) {
        onAutomationTouchRef.current?.(activeTouchTargetRef.current, false);
        activeTouchTargetRef.current = null;
      }
    };
  }, []);
  const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';
  const hasAccessJacks = hardwareConfig.controls.hasDirectAccessJacks;
  const isTascam246 = hardwareConfig.identity.machineId === 'tascam-246';
  const isFostex250 = Boolean(
    hardwareConfig.controls.hasMonmixBus && hardwareConfig.controls.hasDualAuxIn
  );

  const stereoGroups = useMemo(() => {
    const stereoCatalog = getStereoMasterCatalog();
    return STEREO_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: stereoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
    })).filter((g) => g.items.length > 0);
  }, []);

  const masteringGroups = useMemo(() => {
    const stereoCatalog = getStereoMasterCatalog();
    return MASTERING_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: stereoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
    })).filter((g) => g.items.length > 0);
  }, []);

  const masterFxRows: Array<{
    busId: 'fx-bus-1' | 'fx-bus-2';
    retId: 'return-1' | 'return-2';
    title: string;
    testKey: 'fxa' | 'fxb';
    slot: ProcessorRackSlotConfig | null;
    slots: readonly ProcessorRackSlotConfig[];
    chainBypassed: boolean;
    ret: UniversalReturnChannelConfig | null;
  }> = [
    {
      busId: 'fx-bus-1',
      retId: 'return-1',
      title: 'FX A (ESTÉREO)',
      testKey: 'fxa',
      slot: masterFxA,
      slots: masterFxASlots?.length ? masterFxASlots : masterFxA ? [masterFxA] : [],
      chainBypassed: masterFxABusChainBypassed,
      ret: masterFxAReturn,
    },
    {
      busId: 'fx-bus-2',
      retId: 'return-2',
      title: 'FX B (ESTÉREO)',
      testKey: 'fxb',
      slot: masterFxB,
      slots: masterFxBSlots?.length ? masterFxBSlots : masterFxB ? [masterFxB] : [],
      chainBypassed: masterFxBBusChainBypassed,
      ret: masterFxBReturn,
    },
  ];

  const renderFxCards = (stacked: boolean) =>
    (onChangeMasterFxProcessor || masterFxA || masterFxB) && (
      <div
        className={
          stacked
            ? 'flex flex-col justify-between gap-[3px] min-w-0'
            : 'grid grid-cols-1 sm:grid-cols-2 gap-1'
        }
      >
        {masterFxRows.map(({ busId, retId, title, testKey, slots, chainBypassed, ret }) => {
          const nonBypassSlots = slots.filter((s) => s.processorType !== 'bypass');
          const activeSlots = chainBypassed
            ? []
            : nonBypassSlots.filter((s) => !s.bypassed);
          const primarySlot = activeSlots[0] ?? nonBypassSlots[0] ?? slots[0] ?? null;
          const isBypassed = activeSlots.length === 0;
          const selectedType = primarySlot?.processorType ?? 'bypass';
          const desc = getProcessorDescriptor(selectedType);
          const extraCount = Math.max(0, nonBypassSlots.length - 1);
          const chainSummary = nonBypassSlots
            .map((s) => `${getProcessorDescriptor(s.processorType).name}${s.bypassed ? ' (BYP)' : ''}`)
            .join(' → ');
          return (
            <div
              key={busId}
              className={`case-panel ${
                stacked ? 'px-1 py-[1px] gap-[1px]' : 'px-1.5 py-[1px] gap-[1px]'
              } flex flex-col transition-opacity min-w-0 ${isBypassed ? 'opacity-75' : ''}`}
            >
              <div className="flex items-center gap-1 min-w-0">
                <span
                  style={{ color: 'var(--case-ink)' }}
                  className="text-[7px] font-display font-bold tracking-wider whitespace-nowrap leading-none shrink-0"
                >
                  {title.replace(' (ESTÉREO)', '')}
                </span>
                {extraCount > 0 && (
                  <span
                    data-testid={`master-${testKey}-chain-badge`}
                    title={`Cadena multi-ranura: ${chainSummary}`}
                    style={{ color: 'var(--case-accent)' }}
                    className="text-[7px] font-mono font-bold leading-none whitespace-nowrap shrink-0"
                  >
                    +{extraCount}
                  </span>
                )}
                <select
                  aria-label={`Efecto estéreo Master ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                  data-testid={`master-${testKey}-select`}
                  data-bypass={isBypassed ? 'true' : 'false'}
                  value={selectedType}
                  onChange={(e) =>
                    onChangeMasterFxProcessor?.(
                      busId,
                      e.target.value as UniversalProcessorType
                    )
                  }
                  className={`case-select ${
                    isBypassed ? 'case-select-bypass' : ''
                  } flex-1 min-w-0 px-1 py-0 ${
                    stacked ? 'text-[7.5px]' : 'text-[8px]'
                  } font-mono cursor-pointer leading-tight`}
                >
                  <option value="bypass">Sin efecto (Bypass)</option>
                  {stereoGroups.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.items.map((item) => (
                        <option key={item.type} value={item.type}>
                          {item.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {onEditMasterFx && primarySlot && primarySlot.processorType !== 'bypass' && (
                  <button
                    type="button"
                    data-testid={`master-${testKey}-edit-btn`}
                    onClick={() => onEditMasterFx(busId)}
                    title={`Editar ${desc.name} (${title}) y WET/DRY`}
                    className="case-drawn-btn px-1 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                  >
                    Ed.
                  </button>
                )}
                {onToggleMasterFxBypass && primarySlot && primarySlot.processorType !== 'bypass' && (
                  <button
                    type="button"
                    data-testid={`master-${testKey}-bypass-btn`}
                    aria-pressed={!isBypassed}
                    onClick={() => onToggleMasterFxBypass(busId)}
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
                    } px-1 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                  >
                    {isBypassed ? 'BYP' : 'ON'}
                  </button>
                )}
              </div>

              {ret && onUpdateMasterFxReturn && (
                <div className="flex items-center gap-1 pt-0 text-[7px] font-mono">
                  <span
                    style={{ color: 'var(--case-ink-muted)' }}
                    className="shrink-0 leading-none"
                  >
                    RTN
                  </span>
                  <input
                    type="range"
                    aria-label={`Retorno estéreo Master ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                    data-testid={`master-${testKey}-return-slider`}
                    min={0}
                    max={1.4}
                    step={0.02}
                    value={ret.volume}
                    onPointerDown={() => beginTouch(`return:${retId}:volume`)}
                    onPointerUp={endTouch}
                    onPointerCancel={endTouch}
                    onChange={(e) =>
                      onUpdateMasterFxReturn(retId, { volume: Number(e.target.value) })
                    }
                    className="case-range flex-1 min-w-0 h-1 cursor-pointer"
                  />
                  <InlineNumericValue
                    value={ret.volume}
                    min={0}
                    max={1.4}
                    ariaLabel={`Nivel retorno ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                    dataTestId={`master-${testKey}-return-value`}
                    displayText={`${Math.round(ret.volume * 100)}%`}
                    formatEditValue={(v) => String(Math.round(v * 100))}
                    parseEditValue={parsePercentToUnit}
                    style={{ color: 'var(--case-accent)' }}
                    className="font-bold w-7 text-right shrink-0 leading-none text-[7px]"
                    inputClassName="w-9 text-[7px]"
                    title="Clic para escribir % de retorno (0 a 140%)"
                    onCommit={(volume) => onUpdateMasterFxReturn(retId, { volume })}
                  />
                  <button
                    type="button"
                    data-testid={`master-${testKey}-return-mute`}
                    aria-pressed={ret.mute}
                    onClick={() => onUpdateMasterFxReturn(retId, { mute: !ret.mute })}
                    style={
                      ret.mute
                        ? {
                            backgroundColor: 'var(--case-danger)',
                            color: 'var(--case-danger-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`${
                      ret.mute ? 'border rounded-[2px]' : 'case-drawn-btn'
                    } px-1 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                  >
                    M
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge h-full rounded-[4px] border-[1.5px] px-1.5 py-[2px] flex flex-col justify-between gap-[2px]"
    >
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_136px] gap-1 items-stretch flex-1">
        {/* Left: MONITOR / MONMIX + AUX RTN / RCV 1-2 + PHONES */}
        <div className="case-panel px-1.5 py-[2px] flex flex-col justify-between gap-[2px]">
          {isFostex250 ? (
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[7.5px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                PHONES SEL
              </span>
              <div className="case-well flex flex-wrap items-center gap-0.5 p-[1.5px]">
                {FOSTEX_PHONES_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`fostex-phones-${opt.value}`}
                    aria-pressed={fostexPhonesSource === opt.value}
                    onClick={() => onChangeFostexPhonesSource?.(opt.value)}
                    style={
                      fostexPhonesSource === opt.value
                        ? {
                            backgroundColor: 'var(--case-accent)',
                            color: 'var(--case-accent-ink)',
                          }
                        : { color: 'var(--case-well-muted)' }
                    }
                    className="px-1 py-0 text-[7px] font-mono font-bold rounded-[2px] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[7.5px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                BUS MASTER MON
              </span>
              <div className="case-well flex items-center gap-0.5 p-[1.5px]">
                {MONITOR_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => onChangeMonitoringMode(m.value)}
                    style={
                      monitoringMode === m.value
                        ? {
                            backgroundColor: 'var(--case-accent)',
                            color: 'var(--case-accent-ink)',
                          }
                        : { color: 'var(--case-well-muted)' }
                    }
                    className="px-1.5 py-0 text-[8px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {isFostex250 ? (
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <RotaryKnob
                label="AUX IN 1"
                value={auxIn1Level}
                min={0}
                max={1}
                defaultValue={1}
                step={0.02}
                capColor="dark"
                size="xs"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseValue={parsePercentToUnit}
                onChange={(val) => onChangeFostexAuxInLevels?.(val, auxIn2Level)}
                onTouchChange={(touched) => onAutomationTouch?.('master:auxIn1Level', touched)}
              />
              <RotaryKnob
                label="AUX IN 2"
                value={auxIn2Level}
                min={0}
                max={1}
                defaultValue={1}
                step={0.02}
                capColor="dark"
                size="xs"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseValue={parsePercentToUnit}
                onChange={(val) => onChangeFostexAuxInLevels?.(auxIn1Level, val)}
                onTouchChange={(touched) => onAutomationTouch?.('master:auxIn2Level', touched)}
              />
              <RotaryKnob
                label="RCV 1–2"
                value={auxReturnGain}
                min={0}
                max={1}
                defaultValue={0}
                step={0.02}
                capColor="amber"
                size="xs"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseValue={parsePercentToUnit}
                onChange={onChangeAuxReturnGain}
                onTouchChange={(touched) => onAutomationTouch?.('auxReturn:gain', touched)}
              />
              <RotaryKnob
                label="PHONES"
                value={phonesLevel}
                min={0}
                max={1}
                defaultValue={0}
                step={0.02}
                capColor="dark"
                size="xs"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseValue={parsePercentToUnit}
                onChange={onChangePhonesLevel}
                onTouchChange={(touched) => onAutomationTouch?.('master:phonesLevel', touched)}
              />
            </div>
          ) : (
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() => onToggleAuxLoopback(!auxLoopback)}
                className={`${
                  auxLoopback ? 'case-drawn-btn-accent' : 'case-drawn-btn'
                } px-1.5 py-0.5 text-[7.5px] font-mono font-semibold cursor-pointer text-left leading-tight`}
              >
                Loopback AUX: {auxLoopback ? 'ON' : 'OFF'}
              </button>

              <div className="flex items-center gap-1 shrink-0">
                <RotaryKnob
                  label={isMonoAux ? 'AUX RCV' : 'AUX RTN'}
                  value={auxReturnGain}
                  min={0}
                  max={1}
                  defaultValue={0}
                  step={0.02}
                  capColor={isTascam246 ? 'light-grey' : 'dark'}
                  size="xs"
                  darkPanel
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  formatEditValue={(v) => String(Math.round(v * 100))}
                  parseValue={parsePercentToUnit}
                  onChange={onChangeAuxReturnGain}
                  onTouchChange={(touched) => onAutomationTouch?.('auxReturn:gain', touched)}
                />
                <RotaryKnob
                  label="PHONES"
                  value={phonesLevel}
                  min={0}
                  max={1}
                  defaultValue={0}
                  step={0.02}
                  capColor="silver"
                  size="xs"
                  darkPanel
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  formatEditValue={(v) => String(Math.round(v * 100))}
                  parseValue={parsePercentToUnit}
                  onChange={onChangePhonesLevel}
                  onTouchChange={(touched) => onAutomationTouch?.('master:phonesLevel', touched)}
                />
              </div>
            </div>
          )}
        </div>

        {/* Right: Master Fader + Post-Fader LED Meter */}
        <div
          className={`${
            isFostex250 ? 'fostex-fader-plate border rounded-[3px]' : 'case-panel'
          } px-1.5 py-[2px] flex items-start justify-center gap-1.5`}
        >
          <div className="flex-1 min-w-[60px] flex justify-center">
            <LinearFader
              label={isFostex250 ? 'MASTER 1-2' : 'MASTER L/R'}
              value={masterFader}
              defaultValue={0.7}
              variant="master"
              compact
              onChange={onChangeMasterFader}
              onTouchChange={(touched) => onAutomationTouch?.('master:fader', touched)}
            />
          </div>
          <MasterOutputLedMeter
            initialMeters={masterMeters}
            initialPreFaderMeters={masterPreFaderMeters}
            subscribeLiveTelemetry={subscribeLiveTelemetry}
          />
        </div>
      </div>

      {/* Two Shared Stereo Master FX Processors (FX A & FX B) */}
      {renderFxCards(false)}

      {/* Three Stereo & Mastering Insert Slots on Master L/R */}
      {masterInsertSlots && masterInsertSlots.length > 0 && (
        <div
          data-testid="master-inserts-panel"
          className="case-panel px-1.5 py-[1px] grid grid-cols-1 sm:grid-cols-[auto_1fr_auto] items-center gap-1"
        >
          <div className="flex items-center gap-1 min-w-0 shrink-0">
            <span
              style={{ color: 'var(--case-ink)' }}
              title="MASTER ESTÉREO / MASTERING (3 SLOTS)"
              className="text-[7px] font-display font-bold tracking-wider whitespace-nowrap leading-none"
            >
              MASTER
            </span>
            {masterInsertSlots.length > 3 && (
              <span
                data-testid="master-inserts-extra-badge"
                style={{ color: 'var(--case-accent)' }}
                className="text-[7px] font-mono font-bold leading-none whitespace-nowrap"
              >
                +{masterInsertSlots.length - 3}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 min-w-0">
            {masterInsertSlots.slice(0, 3).map((slot, idx) => {
              const hasProc = slot.processorType !== 'bypass';
              const isBypassed = !hasProc || slot.bypassed || masterInsertChainBypassed;
              const desc = getProcessorDescriptor(slot.processorType);
              return (
                <div
                  key={slot.id}
                  data-testid={`master-slot-${idx}`}
                  className={`case-well px-1 py-[1px] flex items-center gap-0.5 rounded-[3px] transition-opacity min-w-0 ${
                    isBypassed ? 'opacity-75' : ''
                  }`}
                >
                  <span
                    style={{ color: 'var(--case-ink-muted)' }}
                    className="text-[7px] font-mono font-bold leading-none whitespace-nowrap shrink-0"
                  >
                    M{idx + 1}
                  </span>
                  <select
                    aria-label={`Slot Master ${idx + 1} Estéreo y Mastering`}
                    data-testid={`master-slot-${idx}-select`}
                    data-bypass={isBypassed ? 'true' : 'false'}
                    value={slot.processorType}
                    onChange={(e) =>
                      onSelectMasterInsertProcessor?.(
                        slot.id,
                        e.target.value as UniversalProcessorType
                      )
                    }
                    className={`case-select ${
                      isBypassed ? 'case-select-bypass' : ''
                    } flex-1 min-w-0 px-0.5 py-0 text-[7px] font-mono cursor-pointer leading-tight`}
                  >
                    <option value="bypass">Sin efecto (Bypass)</option>
                    {masteringGroups.map((group) => (
                      <optgroup key={group.key} label={group.label}>
                        {group.items.map((item) => (
                          <option key={item.type} value={item.type}>
                            {item.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {hasProc && onEditMasterInsertSlot && (
                    <button
                      type="button"
                      data-testid={`master-slot-${idx}-edit-btn`}
                      onClick={() => onEditMasterInsertSlot(slot.id, idx)}
                      title={`Editar ${desc.name} (Master L/R Slot ${idx + 1})`}
                      className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                    >
                      Ed.
                    </button>
                  )}
                  {hasProc && onToggleMasterInsertBypass && (
                    <button
                      type="button"
                      data-testid={`master-slot-${idx}-bypass-btn`}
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
                      } px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                    >
                      {isBypassed ? 'BYP' : 'ON'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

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
              } px-1.5 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
              title="Activar o poner en bypass toda la cadena estéreo/mastering del Bus Master L/R"
            >
              {masterInsertChainBypassed ? 'BYP' : 'ON'}
            </button>
          )}
        </div>
      )}

      {/* Physical Rear/Top Panel Connections Summary */}
      <div
        style={{
          borderColor: 'var(--case-border-muted)',
          color: 'var(--case-ink-muted)',
        }}
        className="pt-[1px] border-t flex items-center justify-between gap-x-1 text-[6.5px] font-mono leading-none whitespace-nowrap overflow-hidden truncate"
      >
        <span>MIC/LINE 1–{hardwareConfig.controls.channelCount}</span>
        {hardwareConfig.controls.hasLineBInputs && (
          <>
            <span>·</span>
            <span>LINE B 5–6</span>
          </>
        )}
        <span>·</span>
        <span>
          {hardwareConfig.noiseReduction.system === 'dolby-c'
            ? 'DOLBY C'
            : hasAccessJacks
            ? `ACCESS 1–${hardwareConfig.controls.channelCount}`
            : 'DOLBY B'}
        </span>
        <span>·</span>
        <span>
          {isFostex250
            ? 'AUX SEND/IN 1-2 · MONMIX · DIRECT OUT'
            : (hardwareConfig.controls.auxSendCount ?? 1) >= 2
            ? 'AUX 1/2'
            : isMonoAux
            ? 'AUX MONO'
            : 'AUX L-R'}
        </span>
        <span>·</span>
        <span>LINE OUT L/R</span>
        {hardwareConfig.controls.hasRearDbxSwitches && (
          <>
            <span>·</span>
            <span>DBX 1-2/3-4</span>
          </>
        )}
        {hardwareConfig.controls.hasRemotePunchPedal && (
          <>
            <span>·</span>
            <span>PEDAL</span>
          </>
        )}
      </div>
    </div>
  );
});
