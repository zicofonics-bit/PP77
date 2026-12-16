import React, { useEffect, useState } from 'react';
import {
  ChannelMeterStageId,
  ChannelTripleMeterTelemetry,
  formatMeterDb,
  StageMeterTelemetry,
  vuRatioToRmsDbfs,
  vuRatioToVuDb,
  zeroVuRelativePeakToDbfs,
} from '../../dsp/metering/ChannelMeter';
import { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import {
  FostexMeterMode,
  RecordingMode,
  TrackRecordState,
} from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  ChannelMixerState,
  TransportStateName,
} from '../../session/Session';
import { VuMeter, vuLinearToBarFraction } from './VuMeter';

interface MeterBridge244Props {
  telemetry: KernelTelemetrySnapshot;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  dbxEnabled: boolean;
  recordingMode: RecordingMode;
  micConnected: boolean;
  connectedDeviceSummary?: string | null;
  availablePhysicalInputs: number;
  hasTestSynthChannel?: boolean;
  audioInputError?: string | null;
  hardwareConfig?: PortastudioHardwareConfig;
  channels?: readonly ChannelMixerState[];
  transportState?: TransportStateName;
  dbxTracks12Enabled?: boolean;
  dbxTracks34Enabled?: boolean;
  dbxTrack4SyncBypass?: boolean;
  fostexMeterMode?: FostexMeterMode;
  trackRecStates?: readonly TrackRecordState[];
  dolbyCServiceBypass?: boolean;
  onToggleDbx: (enabled: boolean) => void;
  onChangeDbxSwitches?: (patch: {
    tracks12?: boolean;
    tracks34?: boolean;
    track4SyncBypass?: boolean;
  }) => void;
  onChangeFostexMeterMode?: (mode: FostexMeterMode) => void;
  onChangeFostexTrackRecordState?: (
    trackIndex: 0 | 1 | 2 | 3,
    state: TrackRecordState
  ) => void;
  onChangeRecordingMode: (mode: RecordingMode) => void;
  onConnectMicrophone: () => void;
  onDismissAudioInputError?: () => void;
  onTriggerSynthNote: (freqHz: number) => void;
}

type BridgeMeterStageId = Exclude<ChannelMeterStageId, 'input'>;
type BridgeMeterFocus = 'auto' | BridgeMeterStageId;

const SYNTH_NOTES = [
  { label: 'C3', freq: 130.81 },
  { label: 'E3', freq: 164.81 },
  { label: 'G3', freq: 196.0 },
  { label: 'A3', freq: 220.0 },
  { label: 'C4', freq: 261.63 },
  { label: 'D4', freq: 293.66 },
  { label: 'E4', freq: 329.63 },
  { label: 'G4', freq: 392.0 },
];

const ZERO_VU_FRAC = vuLinearToBarFraction(1.0); // ~0.708
const PLUS_3VU_FRAC = vuLinearToBarFraction(1.41254); // ~0.910

function meterVisuallyEqual(a: StageMeterTelemetry, b: StageMeterTelemetry): boolean {
  if (a === b) return true;
  if (Boolean(a.clip) !== Boolean(b.clip)) return false;
  // Quantized thresholds avoid skipping any perceivable change while suppressing silent float noise
  const qAInst = a.instant <= 1e-4 ? 0 : Math.round(a.instant * 2000);
  const qBInst = b.instant <= 1e-4 ? 0 : Math.round(b.instant * 2000);
  if (qAInst !== qBInst) return false;
  const qAVu = a.vu <= 1e-4 ? 0 : Math.round(a.vu * 2000);
  const qBVu = b.vu <= 1e-4 ? 0 : Math.round(b.vu * 2000);
  if (qAVu !== qBVu) return false;
  const qAPk = a.peak <= 1e-4 ? 0 : Math.round(a.peak * 2000);
  const qBPk = b.peak <= 1e-4 ? 0 : Math.round(b.peak * 2000);
  return qAPk === qBPk;
}

const StageBarStaticScale: React.FC = React.memo(() => (
  <>
    {/* Zona roja sobre 0 VU */}
    <div
      style={{
        left: `${(ZERO_VU_FRAC * 100).toFixed(1)}%`,
        right: 0,
        backgroundColor: 'rgba(191, 38, 27, 0.2)',
      }}
      className="absolute inset-y-0 pointer-events-none"
    />
    {/* Marca 0 VU */}
    <div
      style={{
        left: `${(ZERO_VU_FRAC * 100).toFixed(1)}%`,
        backgroundColor: 'var(--case-vu-red)',
      }}
      className="absolute inset-y-0 w-[1px] opacity-65 pointer-events-none"
    />
    {/* Marca +3 VU */}
    <div
      style={{
        left: `${(PLUS_3VU_FRAC * 100).toFixed(1)}%`,
        backgroundColor: 'var(--case-vu-red)',
      }}
      className="absolute inset-y-0 w-[1px] opacity-40 pointer-events-none"
    />
  </>
));

const STAGE_META: ReadonlyArray<{
  id: BridgeMeterStageId;
  shortLabel: string;
  fullLabel: string;
  badge: string;
  description: string;
}> = [
  {
    id: 'record',
    shortLabel: 'RECORD',
    fullLabel: 'RECORD LEVEL',
    badge: 'REC',
    description: 'Señal efectiva inmediatamente antes de escritura en cinta (Preamp + EQ + Routing + Bus/Master + NR + Etapa Cinta)',
  },
  {
    id: 'tapePlayback',
    shortLabel: 'TAPE PB',
    fullLabel: 'TAPE PLAYBACK',
    badge: 'PB',
    description: 'Lectura real desde cinta + cabezal + de-énfasis + decodificación NR hacia el mixer',
  },
];

interface StageBarRowProps {
  shortLabel: string;
  fullLabel: string;
  description: string;
  meter: StageMeterTelemetry;
  selected: boolean;
  onSelect: () => void;
}

const StageBarRow: React.FC<StageBarRowProps> = React.memo(({
  shortLabel,
  fullLabel,
  description,
  meter,
  selected,
  onSelect,
}) => {
  const instFrac = vuLinearToBarFraction(meter.instant);
  const vuFrac = vuLinearToBarFraction(meter.vu);
  const peakFrac = vuLinearToBarFraction(meter.peak);
  const vuDb = vuRatioToVuDb(meter.vu);
  const peakDbfs = zeroVuRelativePeakToDbfs(meter.peak);
  const instDbfs = vuRatioToRmsDbfs(meter.instant);

  return (
    <button
      type="button"
      onClick={onSelect}
      title={`${fullLabel} — ${description}\nInst: ${formatMeterDb(instDbfs)} dBFS · VU: ${formatMeterDb(vuDb)} VU · Pico: ${formatMeterDb(peakDbfs)} dBFS${meter.clip ? ' · CLIP ACTIVO' : ''}`}
      aria-label={`${fullLabel}: ${formatMeterDb(vuDb)} VU, pico ${formatMeterDb(peakDbfs)} dBFS${meter.clip ? ', clipping' : ''}`}
      style={{
        borderColor: selected ? 'var(--case-accent)' : 'var(--case-border-muted)',
        backgroundColor: selected ? 'rgba(224, 122, 31, 0.14)' : 'rgba(0, 0, 0, 0.22)',
      }}
      className="w-full flex items-center gap-1 px-1 py-[1.5px] rounded-[2px] border text-left cursor-pointer hover:brightness-110 transition-colors"
    >
      <span
        style={{
          color: selected ? 'var(--case-accent)' : 'var(--case-ink-muted)',
        }}
        className="w-[37px] text-[6.5px] shrink-0 font-display font-bold tracking-wider whitespace-nowrap leading-none"
      >
        {shortLabel}
      </span>

      {/* Mini escala analógica retroiluminada: relleno = Instantáneo, cursor negro = VU (~300ms), pip rojo = Peak */}
      <div
        className="relative flex-1 h-[7px] rounded-[1.5px] vu-glass overflow-hidden"
      >
        <StageBarStaticScale />
        {/* Nivel instantáneo (barra rápida por scaleX GPU sin invalidar layout) */}
        <div
          style={{
            transform: `scaleX(${instFrac.toFixed(4)})`,
            transformOrigin: 'left center',
            willChange: 'transform',
            backgroundColor:
              meter.clip || meter.instant > 1.4125
                ? 'var(--case-vu-red)'
                : meter.instant > 1.0
                ? 'var(--case-accent)'
                : 'rgba(30, 25, 18, 0.42)',
          }}
          className="absolute inset-0 pointer-events-none"
        />
        {/* Nivel promedio VU ~300 ms (aguja vertical por translate3d GPU) */}
        {vuFrac > 0.004 && (
          <div
            style={{
              transform: `translate3d(${(vuFrac * 100).toFixed(2)}%, 0, 0)`,
              willChange: 'transform',
            }}
            className="absolute inset-0 pointer-events-none"
          >
            <div
              style={{ backgroundColor: 'var(--case-vu-ink)' }}
              className="absolute inset-y-0 left-0 -translate-x-[1px] w-[1.8px]"
            />
          </div>
        )}
        {/* Pico máximo (pip rojo retenido por translate3d GPU) */}
        {peakFrac > 0.004 && (
          <div
            style={{
              transform: `translate3d(${(Math.min(0.985, peakFrac) * 100).toFixed(2)}%, 0, 0)`,
              willChange: 'transform',
            }}
            className="absolute inset-0 pointer-events-none"
          >
            <div
              style={{ backgroundColor: 'var(--case-vu-red)' }}
              className="absolute inset-y-0 left-0 -translate-x-[1px] w-[1.5px]"
            />
          </div>
        )}
      </div>

      <span
        style={{
          color: meter.clip
            ? 'var(--case-danger)'
            : meter.vu >= 1.0
            ? 'var(--case-accent)'
            : 'var(--case-ink)',
        }}
        className="w-[26px] text-[6.5px] shrink-0 text-right font-mono font-bold tabular-nums leading-none"
      >
        {formatMeterDb(vuDb)}
      </span>

      <span
        aria-label={meter.clip ? `${fullLabel} clipping activo` : `${fullLabel} sin clipping`}
        style={{
          backgroundColor: meter.clip ? 'var(--case-danger)' : 'transparent',
          borderColor: 'var(--case-danger)',
        }}
        className="w-[5px] h-[5px] rounded-full border shrink-0"
      />
    </button>
  );
});

export function resolveAutoStageForChannel(
  chIdx: number,
  triple: ChannelTripleMeterTelemetry,
  channelState?: ChannelMixerState,
  transportState?: TransportStateName,
  isArmedTrack = false
): { stageId: BridgeMeterStageId; badge: string; meter: StageMeterTelemetry } {
  const isRecordingState =
    transportState === 'RECORD' ||
    transportState === 'RECORD_READY' ||
    transportState === 'RECORD_PAUSE';
  if (isRecordingState && (isArmedTrack || triple.record.peak > 1e-5 || triple.record.clip)) {
    return { stageId: 'record', badge: 'REC', meter: triple.record };
  }
  if (
    triple.tapePlayback.peak > 1e-5 ||
    triple.tapePlayback.clip ||
    (!isArmedTrack && channelState?.inputSelect === 'tape')
  ) {
    return { stageId: 'tapePlayback', badge: 'PB', meter: triple.tapePlayback };
  }
  void chIdx;
  return { stageId: 'record', badge: 'REC', meter: triple.record };
}

interface LiveBridgeChannelColumnProps {
  idx: number;
  initialTriple: ChannelTripleMeterTelemetry;
  initialBusMeter?: StageMeterTelemetry;
  initialTransportState?: TransportStateName;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  chState?: ChannelMixerState;
  trRecState: TrackRecordState;
  isArmedTrack: boolean;
  isFostex250: boolean;
  fostexMeterMode: FostexMeterMode;
  meterFocus: BridgeMeterFocus;
  trackLabelPrefix: string;
  onSelectFocus: (stageId: BridgeMeterStageId) => void;
  onChangeFostexTrackRecordState?: (trackIndex: 0 | 1 | 2 | 3, state: TrackRecordState) => void;
}

const LiveBridgeChannelColumn: React.FC<LiveBridgeChannelColumnProps> = React.memo(({
  idx,
  initialTriple,
  initialBusMeter,
  initialTransportState,
  subscribeLiveTelemetry,
  chState,
  trRecState,
  isArmedTrack,
  isFostex250,
  fostexMeterMode,
  meterFocus,
  trackLabelPrefix,
  onSelectFocus,
  onChangeFostexTrackRecordState,
}) => {
  const [liveState, setLiveState] = useState<{
    triple: ChannelTripleMeterTelemetry;
    busMeter?: StageMeterTelemetry;
    transportState?: TransportStateName;
  }>(() => ({
    triple: initialTriple,
    busMeter: initialBusMeter,
    transportState: initialTransportState,
  }));

  const liveStateRef = React.useRef(liveState);
  liveStateRef.current = liveState;
  const meterFocusRef = React.useRef(meterFocus);
  meterFocusRef.current = meterFocus;
  const isFostexMixerMode = isFostex250 && fostexMeterMode === 'mixer';
  const isFostexMixerRef = React.useRef(isFostexMixerMode);
  isFostexMixerRef.current = isFostexMixerMode;

  useEffect(() => {
    const prev = liveStateRef.current;
    if (
      meterVisuallyEqual(prev.triple.record, initialTriple.record) &&
      meterVisuallyEqual(prev.triple.tapePlayback, initialTriple.tapePlayback) &&
      (!initialBusMeter ||
        (prev.busMeter && meterVisuallyEqual(prev.busMeter, initialBusMeter))) &&
      prev.transportState === initialTransportState
    ) {
      return;
    }
    const next = {
      triple: initialTriple,
      busMeter: initialBusMeter,
      transportState: initialTransportState,
    };
    liveStateRef.current = next;
    setLiveState(next);
  }, [initialTriple, initialBusMeter, initialTransportState]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextTriple = live.telemetry.channelMeters[idx];
      if (!nextTriple) return;
      const nextBus = live.telemetry.busMeters?.[idx];
      const nextTrState = live.transport.state;
      const prev = liveStateRef.current;
      const focus = meterFocusRef.current;

      const trChanged =
        focus === 'auto' && !isFostex250 && prev.transportState !== nextTrState;
      const recSame = meterVisuallyEqual(prev.triple.record, nextTriple.record);
      const pbSame = meterVisuallyEqual(prev.triple.tapePlayback, nextTriple.tapePlayback);
      const busSame =
        !isFostexMixerRef.current ||
        !nextBus ||
        (prev.busMeter ? meterVisuallyEqual(prev.busMeter, nextBus) : false);

      if (!trChanged && recSame && pbSame && busSame) {
        return;
      }

      const next = {
        triple: {
          input: nextTriple.input,
          record: { ...nextTriple.record },
          tapePlayback: { ...nextTriple.tapePlayback },
        },
        busMeter: nextBus ? { ...nextBus } : undefined,
        transportState: nextTrState,
      };
      liveStateRef.current = next;
      setLiveState(next);
    });
  }, [subscribeLiveTelemetry, idx, isFostex250]);

  const triple = liveState.triple;
  const busMeter = liveState.busMeter ?? triple.record;
  const selectedStage = isFostex250
    ? fostexMeterMode === 'mixer'
      ? {
          stageId: 'record' as BridgeMeterStageId,
          badge: idx === 0 ? 'B1/L' : idx === 1 ? 'B2/R' : `B${idx + 1}`,
          meter: busMeter,
        }
      : trRecState === 'record' || trRecState === 'record-ready'
      ? {
          stageId: 'record' as BridgeMeterStageId,
          badge: trRecState === 'record' ? 'REC' : 'RDY',
          meter: triple.record,
        }
      : {
          stageId: 'tapePlayback' as BridgeMeterStageId,
          badge: 'PB',
          meter: triple.tapePlayback,
        }
    : meterFocus === 'auto'
    ? resolveAutoStageForChannel(
        idx,
        triple,
        chState,
        liveState.transportState,
        isArmedTrack
      )
    : {
        stageId: meterFocus,
        badge: STAGE_META.find((m) => m.id === meterFocus)?.badge ?? 'REC',
        meter: triple[meterFocus],
      };

  const activeMeter = selectedStage.meter;
  const activePeakDbfs = zeroVuRelativePeakToDbfs(activeMeter.peak);
  const isOver3VuOrClip = activeMeter.clip || activeMeter.peak > 1.41254;
  const vuTitleLabel = isFostex250
    ? fostexMeterMode === 'mixer'
      ? idx === 0
        ? 'BUS 1 (MIX L)'
        : idx === 1
        ? 'BUS 2 (MIX R)'
        : `BUS ${idx + 1}`
      : `PISTA ${idx + 1} · ${selectedStage.badge}`
    : `${trackLabelPrefix} ${idx + 1} · ${selectedStage.badge}`;

  return (
    <div className="flex flex-col items-center gap-[1.5px] min-w-0">
      <VuMeter
        label={vuTitleLabel}
        stageTag={selectedStage.badge}
        level={activeMeter.vu}
        peakLevel={activeMeter.peak}
        peak={isOver3VuOrClip}
        compact={!isFostex250}
        wide={isFostex250}
      />

      <span
        style={{
          color: activeMeter.clip
            ? 'var(--case-danger)'
            : 'var(--case-ink-muted)',
        }}
        className="w-full max-w-full truncate text-center text-[6px] font-mono tabular-nums whitespace-nowrap leading-none"
        title={`PK ${formatMeterDb(activePeakDbfs)} dBFS · ${formatMeterDb(vuRatioToVuDb(activeMeter.vu))} VU`}
      >
        PK {formatMeterDb(activePeakDbfs)} · {formatMeterDb(vuRatioToVuDb(activeMeter.vu))} VU
      </span>

      {isFostex250 ? (
        <div
          style={{
            borderColor: 'var(--case-border-muted)',
            backgroundColor: 'rgba(0,0,0,0.22)',
          }}
          className="w-full rounded-[3px] border px-1 py-[2px] flex flex-col gap-[2px]"
        >
          <div className="flex items-center justify-between gap-1">
            <span
              style={{ color: 'var(--case-ink-muted)' }}
              className="text-[6.5px] font-display font-bold tracking-wider"
            >
              PISTA {idx + 1}
            </span>
            <div className="flex items-center gap-1">
              <span
                data-testid={`fostex-track-${idx + 1}-rec-led`}
                aria-label={
                  trRecState === 'record'
                    ? `Pista ${idx + 1} grabando (LED fijo)`
                    : trRecState === 'record-ready'
                    ? `Pista ${idx + 1} preparada (LED parpadeando)`
                    : `Pista ${idx + 1} protegida (LED apagado)`
                }
                style={{
                  backgroundColor:
                    trRecState === 'record'
                      ? 'var(--case-danger)'
                      : trRecState === 'record-ready'
                      ? 'var(--case-accent)'
                      : 'transparent',
                  borderColor:
                    trRecState === 'record-ready'
                      ? 'var(--case-accent)'
                      : 'var(--case-danger)',
                }}
                className={`w-2 h-2 rounded-full border-[1.5px] ${
                  trRecState === 'record-ready' ? 'case-led-blink' : ''
                }`}
              />
              <span
                style={{
                  color:
                    trRecState === 'record'
                      ? 'var(--case-danger)'
                      : trRecState === 'record-ready'
                      ? 'var(--case-accent)'
                      : 'var(--case-ink-muted)',
                }}
                className="text-[6.5px] font-mono font-bold"
              >
                {trRecState === 'record'
                  ? 'REC'
                  : trRecState === 'record-ready'
                  ? 'READY'
                  : 'SAFE'}
              </span>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-[1px]">
            {(
              [
                { id: 'safe', label: 'SAFE' },
                { id: 'record-ready', label: 'RDY' },
                { id: 'record', label: 'REC' },
              ] as const
            ).map((st) => {
              const active = trRecState === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  data-testid={`fostex-track-${idx + 1}-state-${st.id}`}
                  aria-pressed={active}
                  onClick={() =>
                    onChangeFostexTrackRecordState?.(idx as 0 | 1 | 2 | 3, st.id)
                  }
                  style={
                    active
                      ? st.id === 'record'
                        ? {
                            backgroundColor: 'var(--case-danger)',
                            color: 'var(--case-danger-ink)',
                          }
                        : st.id === 'record-ready'
                        ? {
                            backgroundColor: 'var(--case-accent)',
                            color: 'var(--case-accent-ink)',
                          }
                        : {
                            backgroundColor: 'var(--case-btn-bg)',
                            color: 'var(--case-btn-ink)',
                          }
                      : { color: 'var(--case-well-muted)' }
                  }
                  className="py-[1px] text-[6.5px] font-mono font-bold rounded-[2px] cursor-pointer leading-none"
                >
                  {st.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="w-full flex flex-col gap-[1px]">
          {STAGE_META.map((meta) => (
            <StageBarRow
              key={meta.id}
              shortLabel={meta.shortLabel}
              fullLabel={`CH ${idx + 1} ${meta.fullLabel}`}
              description={meta.description}
              meter={triple[meta.id]}
              selected={selectedStage.stageId === meta.id}
              onSelect={() => onSelectFocus(meta.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
});

const LiveBridgeMasterVuColumn: React.FC<{
  initialMasterMeters: readonly [StageMeterTelemetry, StageMeterTelemetry];
  initialBusOverloadL: boolean;
  initialBusOverloadR: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  isWideConsole: boolean;
}> = React.memo(({
  initialMasterMeters,
  initialBusOverloadL,
  initialBusOverloadR,
  subscribeLiveTelemetry,
  isWideConsole,
}) => {
  const [masterState, setMasterState] = useState<{
    meters: readonly [StageMeterTelemetry, StageMeterTelemetry];
    olL: boolean;
    olR: boolean;
  }>(() => ({
    meters: initialMasterMeters,
    olL: initialBusOverloadL,
    olR: initialBusOverloadR,
  }));
  const masterRef = React.useRef(masterState);
  masterRef.current = masterState;

  useEffect(() => {
    const prev = masterRef.current;
    if (
      meterVisuallyEqual(prev.meters[0], initialMasterMeters[0]) &&
      meterVisuallyEqual(prev.meters[1], initialMasterMeters[1]) &&
      prev.olL === initialBusOverloadL &&
      prev.olR === initialBusOverloadR
    ) {
      return;
    }
    const next = {
      meters: initialMasterMeters,
      olL: initialBusOverloadL,
      olR: initialBusOverloadR,
    };
    masterRef.current = next;
    setMasterState(next);
  }, [initialMasterMeters, initialBusOverloadL, initialBusOverloadR]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const m = live.telemetry.masterMeters;
      const olL = Boolean(live.telemetry.busOverloadL);
      const olR = Boolean(live.telemetry.busOverloadR);
      const prev = masterRef.current;
      if (
        prev.olL === olL &&
        prev.olR === olR &&
        meterVisuallyEqual(prev.meters[0], m[0]) &&
        meterVisuallyEqual(prev.meters[1], m[1])
      ) {
        return;
      }
      const next = {
        meters: [{ ...m[0] }, { ...m[1] }] as const,
        olL,
        olR,
      };
      masterRef.current = next;
      setMasterState(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <div
      style={{ borderColor: 'var(--case-border-muted)' }}
      title="Barra: Inst · Aguja: VU 300ms · Rojo: Pico dBFS"
      className={`flex flex-col items-center gap-0.5 ${
        isWideConsole ? 'pl-[2px] 2xl:pl-1.5' : 'pl-1.5'
      } border-l shrink-0`}
    >
      <div className={`flex items-center ${isWideConsole ? 'gap-[1px] 2xl:gap-1' : 'gap-1'}`}>
        <VuMeter
          label="MASTER L"
          level={masterState.meters[0].vu}
          peakLevel={masterState.meters[0].peak}
          peak={
            masterState.olL ||
            masterState.meters[0].clip ||
            masterState.meters[0].peak > 1.41254
          }
          compact
          showNumericReadout
        />
        <VuMeter
          label="MASTER R"
          level={masterState.meters[1].vu}
          peakLevel={masterState.meters[1].peak}
          peak={
            masterState.olR ||
            masterState.meters[1].clip ||
            masterState.meters[1].peak > 1.41254
          }
          compact
          showNumericReadout
        />
      </div>
    </div>
  );
});

const LiveExpandedTriVuMatrix: React.FC<{
  initialChannelMeters: readonly ChannelTripleMeterTelemetry[];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialChannelMeters, subscribeLiveTelemetry }) => {
  const [channelMeters, setChannelMeters] = useState(initialChannelMeters);
  const metersRef = React.useRef(channelMeters);
  metersRef.current = channelMeters;

  useEffect(() => {
    setChannelMeters(initialChannelMeters);
  }, [initialChannelMeters]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextList = live.telemetry.channelMeters;
      const prevList = metersRef.current;
      let changed = prevList.length !== nextList.length;
      if (!changed) {
        for (let i = 0; i < nextList.length; i++) {
          if (
            !meterVisuallyEqual(prevList[i].record, nextList[i].record) ||
            !meterVisuallyEqual(prevList[i].tapePlayback, nextList[i].tapePlayback)
          ) {
            changed = true;
            break;
          }
        }
      }
      if (!changed) return;
      const cloned = nextList.map((t) => ({
        input: t.input,
        record: { ...t.record },
        tapePlayback: { ...t.tapePlayback },
      }));
      metersRef.current = cloned;
      setChannelMeters(cloned);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <div
      style={{ borderColor: 'var(--case-border-muted)' }}
      className="case-panel-soft p-1.5 flex flex-col gap-1 border-b"
    >
      {STAGE_META.map((stageMeta) => (
        <div key={stageMeta.id} className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2">
            <span
              style={{ color: 'var(--case-accent)' }}
              className="text-[7.5px] font-display font-bold tracking-wider uppercase"
            >
              {stageMeta.fullLabel}
            </span>
            <span
              style={{ color: 'var(--case-ink-muted)' }}
              className="text-[6.5px] font-mono truncate"
            >
              {stageMeta.description}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1">
            {channelMeters.map((triple, idx) => {
              const m = triple[stageMeta.id];
              const instDbfs = vuRatioToRmsDbfs(m.instant);
              const vuDb = vuRatioToVuDb(m.vu);
              const peakDbfs = zeroVuRelativePeakToDbfs(m.peak);
              return (
                <div
                  key={idx}
                  style={{ borderColor: 'var(--case-border-muted)' }}
                  className="flex flex-col items-center p-1 rounded-[3px] border bg-black/20"
                >
                  <VuMeter
                    label={`CH ${idx + 1} · ${stageMeta.badge}`}
                    stageTag={stageMeta.badge}
                    level={m.vu}
                    peakLevel={m.peak}
                    peak={m.clip || m.peak > 1.41254}
                    compact
                  />
                  <div
                    style={{ color: 'var(--case-ink-muted)' }}
                    className="w-full mt-0.5 grid grid-cols-3 text-[6.5px] font-mono tabular-nums text-center leading-tight"
                  >
                    <span title="Nivel instantáneo (RMS 2.5 ms)">
                      IN {formatMeterDb(instDbfs)}
                    </span>
                    <span
                      style={{ color: m.vu >= 1 ? 'var(--case-accent)' : undefined }}
                      title="Nivel promedio VU (~300 ms)"
                    >
                      VU {formatMeterDb(vuDb)}
                    </span>
                    <span
                      style={{ color: m.clip ? 'var(--case-danger)' : undefined }}
                      title="Pico máximo (dBFS)"
                    >
                      PK {formatMeterDb(peakDbfs)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
});

const LiveBridgeBusOverloadBar: React.FC<{
  initialOverloadL: boolean;
  initialOverloadR: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}> = React.memo(({ initialOverloadL, initialOverloadR, subscribeLiveTelemetry }) => {
  const [ol, setOl] = useState<[boolean, boolean]>([initialOverloadL, initialOverloadR]);
  const olRef = React.useRef(ol);
  olRef.current = ol;

  useEffect(() => {
    if (olRef.current[0] === initialOverloadL && olRef.current[1] === initialOverloadR) return;
    const next: [boolean, boolean] = [initialOverloadL, initialOverloadR];
    olRef.current = next;
    setOl(next);
  }, [initialOverloadL, initialOverloadR]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextL = Boolean(live.telemetry.busOverloadL);
      const nextR = Boolean(live.telemetry.busOverloadR);
      if (olRef.current[0] === nextL && olRef.current[1] === nextR) return;
      const next: [boolean, boolean] = [nextL, nextR];
      olRef.current = next;
      setOl(next);
    });
  }, [subscribeLiveTelemetry]);

  return (
    <div
      style={{ color: 'var(--case-ink-muted)' }}
      className="flex items-center gap-2 text-[9px] font-mono shrink-0"
    >
      <span className="flex items-center gap-1 whitespace-nowrap">
        <span
          style={{
            backgroundColor: ol[0] ? 'var(--case-danger)' : 'transparent',
            borderColor: 'var(--case-danger)',
          }}
          className="w-2.5 h-2.5 rounded-full border-[1.5px]"
        />
        BUS L OL
      </span>
      <span className="flex items-center gap-1 whitespace-nowrap">
        <span
          style={{
            backgroundColor: ol[1] ? 'var(--case-danger)' : 'transparent',
            borderColor: 'var(--case-danger)',
          }}
          className="w-2.5 h-2.5 rounded-full border-[1.5px]"
        />
        BUS R OL
      </span>
    </div>
  );
});

export const MeterBridge244: React.FC<MeterBridge244Props> = React.memo(({
  telemetry,
  subscribeLiveTelemetry,
  dbxEnabled,
  recordingMode,
  micConnected,
  connectedDeviceSummary,
  availablePhysicalInputs,
  hasTestSynthChannel = false,
  audioInputError = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  channels,
  transportState,
  dbxTracks12Enabled = true,
  dbxTracks34Enabled = true,
  dbxTrack4SyncBypass = false,
  fostexMeterMode = 'recorder',
  trackRecStates = ['safe', 'safe', 'safe', 'safe'] as readonly TrackRecordState[],
  dolbyCServiceBypass = false,
  onToggleDbx,
  onChangeDbxSwitches,
  onChangeFostexMeterMode,
  onChangeFostexTrackRecordState,
  onChangeRecordingMode,
  onConnectMicrophone,
  onDismissAudioInputError,
  onTriggerSynthNote,
}) => {
  const [meterFocus, setMeterFocus] = useState<BridgeMeterFocus>('auto');
  const [expandedTriVu, setExpandedTriVu] = useState(false);

  const handleToggleStageFocus = React.useCallback((stageId: BridgeMeterStageId) => {
    setMeterFocus((prev) => (prev === stageId ? 'auto' : stageId));
  }, []);

  const isFostex250 = Boolean(hardwareConfig.controls.hasRecorderMixerMeterSwitch);
  const isDolbyC = hardwareConfig.noiseReduction.system === 'dolby-c';
  const showDbxSwitch =
    hardwareConfig.controls.hasDbxSwitch &&
    hardwareConfig.noiseReduction.system === 'dbx-type-ii';
  const showRearDbxSwitches =
    showDbxSwitch && Boolean(hardwareConfig.controls.hasRearDbxSwitches);
  const showTrack4SyncBypass =
    showRearDbxSwitches && Boolean(hardwareConfig.controls.hasRearTrack4DbxSyncBypass);
  const isDolbyB = hardwareConfig.noiseReduction.system === 'dolby-b';
  const showFourChRec = hardwareConfig.controls.hasFourChannelRecMode;
  const trackLabelPrefix = hardwareConfig.controls.channelCount > 4 ? 'TRK' : 'CH';
  const overloadParam = hardwareConfig.preamp.overloadLedAboveNominalDb;
  const hasOverloadLed = hardwareConfig.preamp.hasOverloadLed !== false;
  const overloadStatusText =
    overloadParam.certainty === 'VERIFIED' ? 'verif.' : 'aprox.';

  const isWideConsole = hardwareConfig.controls.channelCount > 4;
  const armedIndices = React.useMemo(
    () =>
      channels
        ? hardwareConfig.recording.resolveRouting(
            recordingMode,
            channels,
            availablePhysicalInputs
          ).armedTrackIndices
        : [],
    [channels, hardwareConfig, recordingMode, availablePhysicalInputs]
  );

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className={`machine-bridge rounded-[4px] border-[1.5px] ${
        isWideConsole ? 'px-[2px] 2xl:px-1.5' : 'px-1.5'
      } py-[2px] flex flex-col gap-[2px]`}
    >
      {/* Meter Stage Selector & Calibration Reference Header */}
      <div
        style={{ borderColor: 'var(--case-border-muted)' }}
        className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-1 pb-[2px] border-b"
      >
        <div className="flex items-center gap-1 flex-wrap">
          {isFostex250 ? (
            <>
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[7.5px] font-display font-bold tracking-wider uppercase whitespace-nowrap"
              >
                4 VU METERS:
              </span>
              <div className="case-well flex items-center gap-0.5 p-[1.5px]">
                {(
                  [
                    { id: 'recorder', label: 'RECORDER (T1–4)' },
                    { id: 'mixer', label: 'MIXER (BUS 1–4)' },
                  ] as const
                ).map((opt) => {
                  const active = fostexMeterMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`fostex-meter-mode-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => onChangeFostexMeterMode?.(opt.id)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                            }
                          : { color: 'var(--case-well-muted)' }
                      }
                      className="px-1.5 py-0 text-[7.5px] font-display font-bold rounded-[2px] whitespace-nowrap cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[7.5px] font-display font-bold tracking-wider uppercase whitespace-nowrap"
              >
                VU CANAL:
              </span>
              <div className="case-well flex items-center gap-0.5 p-[1.5px]">
                {(
                  [
                    { id: 'auto', label: 'AUTO' },
                    { id: 'record', label: 'RECORD' },
                    { id: 'tapePlayback', label: 'TAPE PB' },
                  ] as const
                ).map((opt) => {
                  const active = meterFocus === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setMeterFocus(opt.id)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                            }
                          : { color: 'var(--case-well-muted)' }
                      }
                      className="px-1.5 py-0 text-[7.5px] font-display font-bold rounded-[2px] whitespace-nowrap cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                aria-expanded={expandedTriVu}
                onClick={() => setExpandedTriVu((v) => !v)}
                style={
                  expandedTriVu
                    ? {
                        backgroundColor: 'var(--case-btn-bg)',
                        color: 'var(--case-accent)',
                        borderColor: 'var(--case-accent)',
                      }
                    : undefined
                }
                className="case-drawn-btn px-1.5 py-0 text-[7.5px] font-mono font-bold whitespace-nowrap cursor-pointer"
                title="Expandir los 8 medidores de aguja completos (RECORD y TAPE PLAYBACK por canal)"
              >
                {expandedTriVu ? 'Vista Compacta' : '8 VU + dBFS'}
              </button>
            </>
          )}
        </div>

        <span
          style={{ color: 'var(--case-ink-muted)' }}
          className="text-[7px] font-mono tabular-nums whitespace-nowrap truncate"
          title="0 VU equivale a -20,0 dBFS pico digital interno (-23,0 dBFS RMS senoidal, aproximación configurable). Barra = instantáneo · Aguja = VU 300ms · Rojo = Peak dBFS."
        >
          {isFostex250
            ? fostexMeterMode === 'mixer'
              ? 'MIXER: VU 1–2 L/R · VU 3–4 B3–4'
              : 'RECORDER: P1–4 (-10/+15 dBV)'
            : hasOverloadLed
            ? `0 VU=-20 dBFS · OL +${overloadParam.value} dB (${overloadStatusText})`
            : `0 VU=-20 dBFS · Máx ${hardwareConfig.preamp.maxInputVolts.value} V`}
        </span>
      </div>

      {/* 4 Channel/Track VU Columns (+ 2 Master VU Meters on TASCAM/TEAC; Fostex 250 has 4 VU meters total) */}
      <div
        style={{ borderColor: 'var(--case-border-muted)' }}
        className={`flex flex-wrap ${
          isWideConsole ? 'xl:flex-nowrap gap-[2px] 2xl:gap-1' : 'sm:flex-nowrap gap-1'
        } items-start justify-between pb-[2px] border-b`}
      >
        <div
          className={`flex-1 grid grid-cols-2 sm:grid-cols-4 ${
            isWideConsole ? 'gap-[1px] 2xl:gap-1' : 'gap-1'
          } min-w-0`}
        >
          {telemetry.channelMeters.map((triple, idx) => {
            const chState = channels?.[idx];
            const trRecState: TrackRecordState = trackRecStates[idx] ?? 'safe';
            const isArmedTrack = isFostex250
              ? trRecState !== 'safe'
              : armedIndices.includes(idx as 0 | 1 | 2 | 3);

            return (
              <LiveBridgeChannelColumn
                key={idx}
                idx={idx}
                initialTriple={triple}
                initialBusMeter={telemetry.busMeters?.[idx]}
                initialTransportState={transportState}
                subscribeLiveTelemetry={subscribeLiveTelemetry}
                chState={chState}
                trRecState={trRecState}
                isArmedTrack={isArmedTrack}
                isFostex250={isFostex250}
                fostexMeterMode={fostexMeterMode}
                meterFocus={meterFocus}
                trackLabelPrefix={trackLabelPrefix}
                onSelectFocus={handleToggleStageFocus}
                onChangeFostexTrackRecordState={onChangeFostexTrackRecordState}
              />
            );
          })}
        </div>

        {!isFostex250 && (
          <LiveBridgeMasterVuColumn
            initialMasterMeters={telemetry.masterMeters}
            initialBusOverloadL={telemetry.busOverloadL}
            initialBusOverloadR={telemetry.busOverloadR}
            subscribeLiveTelemetry={subscribeLiveTelemetry}
            isWideConsole={isWideConsole}
          />
        )}
      </div>

      {/* Expandable 12-Meter Analog Needle Matrix + Detailed Inst / VU / Peak dBFS Readout */}
      {expandedTriVu && (
        <LiveExpandedTriVuMatrix
          initialChannelMeters={telemetry.channelMeters}
          subscribeLiveTelemetry={subscribeLiveTelemetry}
        />
      )}

      {/* Hardware Switches Bar: NR System, Recording Mode, BUS Overload LEDs */}
      <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-1">
        <div className="flex items-center gap-1 min-w-0">
          {showDbxSwitch ? (
            <div
              className={`case-panel-soft flex ${
                showTrack4SyncBypass ? 'flex-wrap xl:flex-nowrap gap-0.5 px-1' : 'flex-wrap gap-1 px-1.5'
              } items-center py-[1px]`}
            >
              <span
                style={{ color: 'var(--case-ink)' }}
                className={`${
                  showTrack4SyncBypass ? 'text-[8px]' : 'text-[9px]'
                } font-display font-bold tracking-wider whitespace-nowrap`}
              >
                DBX TYPE II
              </span>
              <button
                type="button"
                data-testid="dbx-master-btn"
                onClick={() => onToggleDbx(!dbxEnabled)}
                style={
                  dbxEnabled
                    ? {
                        backgroundColor: 'var(--case-ok)',
                        color: 'var(--case-ok-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : undefined
                }
                className={`${
                  showTrack4SyncBypass ? 'px-1 text-[7.5px]' : 'px-1.5 text-[8.5px]'
                } py-0 font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer leading-tight ${
                  dbxEnabled ? '' : 'case-drawn-btn'
                }`}
              >
                {dbxEnabled ? 'ON (NR)' : 'BYPASS'}
              </button>
              {showRearDbxSwitches && onChangeDbxSwitches && (
                <>
                  <button
                    type="button"
                    data-testid="dbx-pair-12-btn"
                    aria-pressed={dbxTracks12Enabled}
                    onClick={() => onChangeDbxSwitches({ tracks12: !dbxTracks12Enabled })}
                    title="Conmutador trasero dbx II Pistas 1–2"
                    style={
                      dbxTracks12Enabled
                        ? {
                            backgroundColor: 'var(--case-accent-2)',
                            color: 'var(--case-accent-2-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`px-1 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      dbxTracks12Enabled ? '' : 'case-drawn-btn'
                    }`}
                  >
                    1–2 {dbxTracks12Enabled ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    data-testid="dbx-pair-34-btn"
                    aria-pressed={dbxTracks34Enabled}
                    onClick={() => onChangeDbxSwitches({ tracks34: !dbxTracks34Enabled })}
                    title="Conmutador trasero dbx II Pistas 3–4"
                    style={
                      dbxTracks34Enabled
                        ? {
                            backgroundColor: 'var(--case-accent-2)',
                            color: 'var(--case-accent-2-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`px-1 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      dbxTracks34Enabled ? '' : 'case-drawn-btn'
                    }`}
                  >
                    3–4 {dbxTracks34Enabled ? 'ON' : 'OFF'}
                  </button>
                  {showTrack4SyncBypass && (
                    <button
                      type="button"
                      data-testid="dbx-t4-sync-btn"
                      aria-pressed={dbxTrack4SyncBypass}
                      onClick={() =>
                        onChangeDbxSwitches({ track4SyncBypass: !dbxTrack4SyncBypass })
                      }
                      title="Bypass dbx en Pista 4 para código de sincronización (FSK/SMPTE)"
                      style={
                        dbxTrack4SyncBypass
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`px-1 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        dbxTrack4SyncBypass ? '' : 'case-drawn-btn'
                      }`}
                    >
                      P4 SYNC {dbxTrack4SyncBypass ? 'BYP' : 'NR'}
                    </button>
                  )}
                </>
              )}
            </div>
          ) : isDolbyC ? (
            <div
              className="case-panel-soft flex items-center gap-1.5 px-1.5 py-0.5"
              title="Dolby C Type II integrado permanente en FOXTEC 250: 4 encoders y 4 decoders independientes sin switch de bypass frontal (bypass solo en Auditoría/Servicio)"
            >
              <span
                style={{ color: 'var(--case-ink)' }}
                className="text-[9px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                DOLBY C TYPE II
              </span>
              <span
                style={{
                  backgroundColor: dolbyCServiceBypass ? 'var(--case-danger)' : 'var(--case-ok)',
                  color: dolbyCServiceBypass ? 'var(--case-danger-ink)' : 'var(--case-ok-ink)',
                  borderColor: 'var(--case-border)',
                }}
                className="px-1.5 py-0.25 text-[8.5px] font-mono font-bold rounded-[2px] border whitespace-nowrap shrink-0"
              >
                {dolbyCServiceBypass ? 'BYPASS SERVICIO' : '4 ENC / 4 DEC'}
              </span>
            </div>
          ) : isDolbyB ? (
            <div
              className="case-panel-soft flex items-center gap-1.5 px-1.5 py-0.5"
              title="Dolby Type B integrado permanente en CATE 144: 2 encoders (grabación L/R) y 4 decoders (reproducción 1–4)"
            >
              <span
                style={{ color: 'var(--case-ink)' }}
                className="text-[9px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                DOLBY B NR
              </span>
              <span
                style={{
                  backgroundColor: 'var(--case-ok)',
                  color: 'var(--case-ok-ink)',
                  borderColor: 'var(--case-border)',
                }}
                className="px-1.5 py-0.25 text-[9px] font-mono font-bold rounded-[2px] border whitespace-nowrap shrink-0"
              >
                FIJO (2 ENC / 4 DEC)
              </span>
            </div>
          ) : (
            <div className="case-panel-soft flex items-center gap-1.5 px-1.5 py-0.5">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                SIN NR INTEGRADO
              </span>
            </div>
          )}

          {/* SYNC / 4 CH REC Mode Switch (or 4-track simultaneous badge on Fostex 250) */}
          <div className="case-well flex items-center gap-0.5 p-0.5">
            {isFostex250 ? (
              <span
                style={{ color: 'var(--case-ink)' }}
                className="px-1.5 py-0.25 text-[8.5px] font-display font-bold rounded-[2px] whitespace-nowrap"
              >
                GRABACIÓN 1–4 PISTAS
              </span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onChangeRecordingMode('sync')}
                  style={
                    recordingMode === 'sync'
                      ? {
                          backgroundColor: 'var(--case-btn-bg)',
                          color: 'var(--case-btn-ink)',
                        }
                      : { color: 'var(--case-well-muted)' }
                  }
                  className="px-1.5 py-0.25 text-[9px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {showFourChRec ? 'SYNC' : 'SYNC (MÁX 2 PISTAS)'}
                </button>
                {showFourChRec && (
                  <button
                    type="button"
                    onClick={() => onChangeRecordingMode('four-channel')}
                    title="4 CH REC: 1→1, 2→2, 3→3, 4→4 sin overdubbing; borra las 4 pistas"
                    style={
                      recordingMode === 'four-channel'
                        ? {
                            backgroundColor: 'var(--case-danger)',
                            color: 'var(--case-danger-ink)',
                          }
                        : { color: 'var(--case-well-muted)' }
                    }
                    className="px-1.5 py-0.25 text-[9px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    4 CH REC
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Bus Overload Indicators */}
        <LiveBridgeBusOverloadBar
          initialOverloadL={telemetry.busOverloadL}
          initialOverloadR={telemetry.busOverloadR}
          subscribeLiveTelemetry={subscribeLiveTelemetry}
        />
      </div>

      {/* Physical Audio Interface Connection + Optional Test Synth Keys */}
      <div
        style={{ borderColor: 'var(--case-border-muted)' }}
        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-1 pt-[1px] border-t"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onConnectMicrophone}
            style={
              micConnected
                ? {
                    backgroundColor: 'var(--case-ok)',
                    color: 'var(--case-ok-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`${
              micConnected ? 'border-[1.5px] rounded-[3px]' : 'case-drawn-btn'
            } px-2 py-0 text-[8.5px] font-sans font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer max-w-[260px] truncate leading-tight`}
            title={connectedDeviceSummary ?? 'Conectar o actualizar canales de la placa de audio'}
          >
            {micConnected
              ? connectedDeviceSummary ?? 'Placa Conectada'
              : 'Conectar / Detectar Placa'}
          </button>

          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[8.5px] font-mono whitespace-nowrap leading-none"
          >
            {availablePhysicalInputs}{' '}
            {availablePhysicalInputs === 1 ? 'entrada física' : 'entradas físicas'}
          </span>
        </div>

        {hasTestSynthChannel && (
          <div className="flex flex-wrap items-center gap-0.5">
            {SYNTH_NOTES.map((n) => (
              <button
                key={n.label}
                type="button"
                onMouseDown={() => onTriggerSynthNote(n.freq)}
                className="case-drawn-btn px-1 py-0 text-[8px] font-mono font-bold cursor-pointer whitespace-nowrap leading-tight"
              >
                {n.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {audioInputError && (
        <div
          role="alert"
          style={{
            backgroundColor: 'var(--case-danger)',
            color: 'var(--case-danger-ink)',
            borderColor: 'var(--case-border)',
          }}
          className="text-[9.5px] font-sans font-medium px-2 py-1 rounded-[3px] border flex items-start justify-between gap-2 leading-snug"
        >
          <span>{audioInputError}</span>
          {onDismissAudioInputError && (
            <button
              type="button"
              onClick={onDismissAudioInputError}
              aria-label="Cerrar aviso de placa"
              className="text-[10px] font-mono font-bold px-1 rounded hover:opacity-80 cursor-pointer shrink-0"
            >
              ✕
            </button>
          )}
        </div>
      )}
    </div>
  );
});
