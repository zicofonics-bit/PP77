import React, { useMemo, useState } from 'react';
import { createCassetteState, CassetteState } from '../../cassette/Cassette';
import { StoredCassetteBundle } from '../../cassette/CassetteLibrary';
import {
  DEFAULT_EXPERIMENTAL_LAB_CONFIG,
  ExperimentalLabConfig,
  TapeCompatibilityAnalysis,
  TransferProcedureAvailability,
  TransferProcedureId,
} from '../../cassette/TapeCompatibility';
import { PhysicalHeadCouplerSnapshot } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import { MachineId, SignalArchitectureSpec } from '../../machines/Machine';
import { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { formatChronologicalMachineMenuLabel, listRegisteredMachines } from '../../machines/MachineRegistry';
import { TransferProvenanceRecord } from '../../cassette/Cassette';

interface CompatibilityLabPanelProps {
  hardwareConfig: PortastudioHardwareConfig;
  currentCassette: CassetteState;
  signalArchitecture: SignalArchitectureSpec;
  compatibility: TapeCompatibilityAnalysis;
  transferAvailability: readonly TransferProcedureAvailability[];
  experimentalLabConfig: ExperimentalLabConfig;
  headCouplerSnapshot: PhysicalHeadCouplerSnapshot | null;
  onRecallPermanentReference: (sourceMachineId?: MachineId) => {
    ok: boolean;
    error?: string;
    compatibility?: TapeCompatibilityAnalysis;
  };
  onDuplicatePermanentReference: (newLabel?: string) => {
    ok: boolean;
    error?: string;
  };
  onExecuteTransfer: (
    procedure: TransferProcedureId,
    options?: {
      targetMachineId?: MachineId;
      label?: string;
      mountResult?: boolean;
    }
  ) => {
    ok: boolean;
    error?: string;
    provenance?: TransferProvenanceRecord;
  };
  onUpdateExperimentalLab: (patch: Partial<ExperimentalLabConfig>) => void;
  onAnalyzeExternalBundle?: (bundle: StoredCassetteBundle) => TapeCompatibilityAnalysis;
  onStatusMessage?: (msg: string) => void;
}

export const CompatibilityLabPanel: React.FC<CompatibilityLabPanelProps> = ({
  hardwareConfig,
  currentCassette,
  signalArchitecture,
  compatibility,
  transferAvailability,
  experimentalLabConfig,
  headCouplerSnapshot,
  onRecallPermanentReference,
  onDuplicatePermanentReference,
  onExecuteTransfer,
  onUpdateExperimentalLab,
  onAnalyzeExternalBundle,
  onStatusMessage,
}) => {
  const registeredMachines = useMemo(
    () => listRegisteredMachines().filter((m) => m.implementationStatus === 'full-dsp'),
    []
  );

  const [refSourceMachineId, setRefSourceMachineId] = useState<MachineId>('tascam-246');
  const [duplicateLabel, setDuplicateLabel] = useState('');
  const [transferTargetMachineId, setTransferTargetMachineId] = useState<MachineId>(
    hardwareConfig.identity.machineId
  );
  const [transferLabel, setTransferLabel] = useState('');
  const [mountTransferResult, setMountTransferResult] = useState(true);
  const [lastProvenance, setLastProvenance] = useState<TransferProvenanceRecord | null>(null);
  const [sampleAnalysis, setSampleAnalysis] = useState<{
    title: string;
    analysis: TapeCompatibilityAnalysis;
  } | null>(null);

  const couplingRows = headCouplerSnapshot?.rows ?? compatibility.couplingRows;

  const caseBadgeColor =
    compatibility.caseType === 'A'
      ? { bg: 'var(--case-ok)', ink: 'var(--case-ok-ink)', label: 'CLASE A · COMPATIBLE DIRECTO' }
      : compatibility.caseType === 'B'
      ? { bg: 'var(--case-accent)', ink: 'var(--case-accent-ink)', label: 'CLASE B · DIFERENCIAS OPERATIVAS' }
      : compatibility.caseType === 'C'
      ? { bg: 'var(--case-accent-2)', ink: 'var(--case-accent-2-ink)', label: 'CLASE C · COMPATIBILIDAD LIMITADA' }
      : { bg: 'var(--case-danger)', ink: 'var(--case-danger-ink)', label: 'CLASE D · INCOMPATIBLE FÍSICAMENTE' };

  const inspectSampleMedium = () => {
    if (!onAnalyzeExternalBundle) return;
    const sampleState = createCassetteState({
      id: 'sample-mk20-probe',
      label: 'Cartucho Propietario MK20 (12 Pistas · 1/2")',
      formulationId: 'akai-mk20-oxide',
      lengthCode: 'MK20-20',
      formatId: 'akai-mk20-cartridge',
    });
    const analysis = onAnalyzeExternalBundle({
      state: {
        ...sampleState,
        originMachineId: 'akai-mk20-external',
        recordedTrackCount: 12,
        recordedSpeedIps: 3.75,
        recordedSpeedMetersPerSec: 0.09525,
        recordedNrSystem: 'dbx-type-ii',
        recordedEqMicroseconds: 70,
        sourceMachineLabel: 'Cartucho MK20 1/2" (12 pistas)',
      },
      sampleRate: 48000,
      chunks: [],
      updatedAtMs: Date.now(),
    });
    setSampleAnalysis({
      title: 'Inspección: Cartucho MK20 12 pistas (12.7 mm)',
      analysis,
    });
  };

  return (
    <div className="mt-4 flex flex-col gap-4" data-testid="compatibility-lab-panel">
      {/* 1. Signal Architecture Separation */}
      <div className="case-panel p-3 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-display font-bold">
            Arquitectura Real de Señal · {hardwareConfig.identity.shortName}
          </span>
          <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
            Separación estricta Consola vs Mecanismo
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px] tabular-nums">
          <div className="case-well p-2">
            <div style={{ color: 'var(--case-well-muted)' }} className="text-[9px]">
              MIXER CHANNELS
            </div>
            <div className="text-sm font-bold" data-testid="arch-mixer-channels">
              {signalArchitecture.mixerChannels}
            </div>
          </div>
          <div className="case-well p-2">
            <div style={{ color: 'var(--case-well-muted)' }} className="text-[9px]">
              RECORDER TRACKS
            </div>
            <div className="text-sm font-bold" data-testid="arch-recorder-tracks">
              {signalArchitecture.recorderTracks}
            </div>
          </div>
          <div className="case-well p-2">
            <div style={{ color: 'var(--case-well-muted)' }} className="text-[9px]">
              PLAYBACK CHANNELS
            </div>
            <div className="text-sm font-bold">{signalArchitecture.playbackChannels}</div>
          </div>
          <div className="case-well p-2">
            <div style={{ color: 'var(--case-well-muted)' }} className="text-[9px]">
              MASTER OUTPUTS
            </div>
            <div className="text-sm font-bold">{signalArchitecture.masterOutputs}</div>
          </div>
          <div className="case-well p-2">
            <div style={{ color: 'var(--case-well-muted)' }} className="text-[9px]">
              AUX SENDS / RET
            </div>
            <div className="text-sm font-bold">
              {signalArchitecture.auxSends} / {signalArchitecture.auxReturns}
            </div>
          </div>
        </div>

        {signalArchitecture.architectureSummary && (
          <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
            {signalArchitecture.architectureSummary}
          </p>
        )}
      </div>

      {/* 2. Permanent Reference Multitrack */}
      <div className="case-panel p-3 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-display font-bold">
              Grabación de Referencia Multitrack Permanente (~20 s)
            </div>
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
              Cinta maestra protegida contra borrado, regrabación o edición destructiva. Útil para audicionar y comparar máquinas entre sí.
            </p>
          </div>
          {currentCassette.isPermanentReference && (
            <span
              data-testid="permanent-ref-active-badge"
              style={{
                backgroundColor: 'var(--case-accent-2)',
                color: 'var(--case-accent-2-ink)',
              }}
              className="px-2 py-0.5 text-[10px] font-mono font-bold rounded-[2px] whitespace-nowrap"
            >
              REFERENCIA ACTIVA (SOLO LECTURA)
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-end">
          <label style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
            Máquina de origen al generar/montar referencia
            <select
              data-testid="ref-source-machine-select"
              value={refSourceMachineId}
              onChange={(e) => setRefSourceMachineId(e.target.value as MachineId)}
              className="case-select mt-1 w-full px-2 py-1.5 text-xs"
            >
              {registeredMachines.map((m) => (
                <option key={m.machineId} value={m.machineId}>
                  {formatChronologicalMachineMenuLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="recall-permanent-ref-btn"
            onClick={() => {
              const res = onRecallPermanentReference(refSourceMachineId);
              onStatusMessage?.(
                res.ok
                  ? `Referencia permanente (${refSourceMachineId}) montada en bandeja en modo solo lectura.`
                  : res.error ?? 'No se pudo montar la referencia permanente.'
              );
            }}
            className="case-drawn-btn-accent px-3 py-1.5 text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            Montar Referencia Permanente
          </button>
        </div>

        {(currentCassette.isPermanentReference || currentCassette.referenceMaterialId) && (
          <div
            data-testid="permanent-ref-metadata-card"
            className="case-panel-soft p-2.5 flex flex-col gap-1.5 text-[10.5px] font-mono tabular-nums"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>ID Material:</strong> {currentCassette.referenceMaterialId ?? currentCassette.id}
              </span>
              <span>
                <strong>Origen:</strong> {currentCassette.sourceMachineLabel ?? currentCassette.originMachineId} ·{' '}
                {(currentCassette.recordedFormulationId ?? currentCassette.formulationId).toUpperCase()} ({currentCassette.lengthCode})
              </span>
            </div>
            <div style={{ color: 'var(--case-ink-muted)' }}>
              <strong>Soporte:</strong> {currentCassette.format} · {currentCassette.recordedSpeedIps ?? compatibility.recordedSpeedIps} ips ·{' '}
              {currentCassette.recordedOrientation === 'bidirectional' ? 'Bidireccional' : 'Unidireccional (Forward)'} ·{' '}
              NR {currentCassette.recordedNrSystem ?? compatibility.recordedNrSystem} · EQ {currentCassette.recordedEqMicroseconds ?? compatibility.recordedEqMicroseconds} µs ·{' '}
              Bias {(currentCassette.recordedBiasTrim ?? 0.5).toFixed(2)}
            </div>
            {currentCassette.recordedPhysicalDistribution && currentCassette.recordedPhysicalDistribution.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 pt-1">
                {currentCassette.recordedPhysicalDistribution.map((tr) => (
                  <div
                    key={tr.trackNumber}
                    className="px-2 py-1 border border-[var(--case-border-muted)] rounded-[2px]"
                  >
                    <span className="font-bold">Pista {tr.trackNumber}</span> ({tr.centerMm.toFixed(2)} mm / {tr.widthMm.toFixed(2)} mm · {tr.direction}): {tr.instrumentLabel}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="pt-2 border-t grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-end"
        >
          <label style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
            Etiqueta para copia editable (opcional)
            <input
              type="text"
              value={duplicateLabel}
              placeholder="Ej. Demo 1982 (Copia editable)"
              onChange={(e) => setDuplicateLabel(e.target.value)}
              className="case-input mt-1 w-full px-2 py-1 text-xs"
            />
          </label>
          <button
            type="button"
            data-testid="duplicate-permanent-ref-btn"
            onClick={() => {
              const res = onDuplicatePermanentReference(duplicateLabel.trim() || undefined);
              onStatusMessage?.(
                res.ok
                  ? 'Copia editable creada y montada sin modificar la cinta de referencia original.'
                  : res.error ?? 'Error al duplicar soporte.'
              );
            }}
            className="case-drawn-btn px-3 py-1.5 text-xs font-mono font-semibold cursor-pointer whitespace-nowrap"
          >
            Duplicar como Copia Editable
          </button>
        </div>
      </div>

      {/* 3. Physical Tape Compatibility & Head-to-Tape Coupling */}
      <div className="case-panel p-3 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              data-testid="compatibility-case-badge"
              style={{ backgroundColor: caseBadgeColor.bg, color: caseBadgeColor.ink }}
              className="px-2 py-0.5 text-[10px] font-mono font-bold rounded-[2px]"
            >
              {caseBadgeColor.label}
            </span>
            {compatibility.isExperimentalOverride && (
              <span
                style={{ backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }}
                className="px-2 py-0.5 text-[10px] font-mono font-bold rounded-[2px]"
              >
                OVERRIDE LAB EXPERIMENTAL
              </span>
            )}
          </div>
          <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] font-mono tabular-nums">
            {compatibility.tapeGeometry.mediumLabel} · {compatibility.tapeGeometry.tapeWidthMm} mm ·{' '}
            {compatibility.tapeGeometry.tapeThicknessMicrons} µm
          </span>
        </div>

        <p className="text-xs font-semibold">{compatibility.summary}</p>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px] font-mono tabular-nums">
          <div className="case-panel-soft p-2">
            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
              VELOCIDAD GRABADA → LECTOR
            </div>
            <div className="font-bold">
              {compatibility.recordedSpeedIps.toFixed(3)} → {compatibility.activeMachineSpeedIps.toFixed(3)} ips (×
              {compatibility.playbackRateMultiplier.toFixed(2)})
            </div>
          </div>
          <div className="case-panel-soft p-2">
            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
              DESVÍO PITCH
            </div>
            <div className="font-bold">
              {compatibility.pitchShiftSemitones > 0 ? '+' : ''}
              {compatibility.pitchShiftSemitones.toFixed(2)} st
            </div>
          </div>
          <div className="case-panel-soft p-2">
            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
              ECUALIZACIÓN / NR
            </div>
            <div className="font-bold">
              {compatibility.recordedEqMicroseconds}→{compatibility.machineEqMicroseconds} µs ·{' '}
              {compatibility.recordedNrSystem} / {compatibility.machineNrSystem}
            </div>
          </div>
          <div className="case-panel-soft p-2">
            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
              AZIMUT / SENTIDO
            </div>
            <div className="font-bold">
              Δ {compatibility.azimuthDeltaDeg.toFixed(2)}° ·{' '}
              {compatibility.tapeGeometry.unidirectional ? 'Unidireccional' : 'Bidireccional (incompatible)'}
            </div>
          </div>
        </div>

        {compatibility.consequences.length > 0 && (
          <ul className="text-[11px] list-disc pl-4 flex flex-col gap-0.5">
            {compatibility.consequences.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}

        {/* Head-to-Tape Physical Coupling Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[10.5px] font-mono tabular-nums">
            <thead>
              <tr
                style={{ borderColor: 'var(--case-border)', color: 'var(--case-ink-muted)' }}
                className="border-b"
              >
                <th className="py-1 pr-2">Cabezal</th>
                <th className="py-1 pr-2">Centro / Ancho</th>
                <th className="py-1 pr-2">Pistas Captadas</th>
                <th className="py-1 pr-2">Ganancia</th>
                <th className="py-1">Pérdida Azimut / Notas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--case-border-muted)]">
              {couplingRows.map((row) => (
                <tr key={row.machineTrackIndex}>
                  <td className="py-1 pr-2 font-bold">R/P {row.machineTrackIndex + 1}</td>
                  <td className="py-1 pr-2">
                    {row.headCenterMm.toFixed(2)} mm ({row.headWidthMm.toFixed(2)} mm)
                  </td>
                  <td className="py-1 pr-2">
                    {row.contributions.length === 0
                      ? 'Sin acoplamiento físico'
                      : row.contributions
                          .map(
                            (c) =>
                              `P${c.sourceTrackIndex + 1} (${Math.round(c.overlapRatio * 100)}%)`
                          )
                          .join(' + ')}
                  </td>
                  <td className="py-1 pr-2">{(row.totalPickupGain * 100).toFixed(0)}%</td>
                  <td className="py-1">
                    -{row.azimuthLossDb.toFixed(1)} dB
                    {row.hasPartialAdjacentPickup ? ' · Diafonía adyacente' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Physical Compatibility Pre-Analyzer */}
        {onAnalyzeExternalBundle && (
          <div
            style={{ borderColor: 'var(--case-border-muted)' }}
            className="pt-2 border-t flex flex-col gap-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] font-mono">
                Probar diagnóstico físico sobre formatos externos sin alterar la cinta montada:
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="probe-mk20-case-d-btn"
                  onClick={() => inspectSampleMedium()}
                  className="case-drawn-btn px-2 py-1 text-[10px] font-mono cursor-pointer"
                >
                  Probar Cartucho MK20 (Clase D)
                </button>
              </div>
            </div>
            {sampleAnalysis && (
              <div
                data-testid="probe-analysis-result"
                className="case-panel-soft p-2.5 text-[11px] flex flex-col gap-1"
              >
                <div className="font-mono font-bold">
                  {sampleAnalysis.title} → {sampleAnalysis.analysis.compatibilityLabel}
                </div>
                <p>{sampleAnalysis.analysis.blockedReason ?? sampleAnalysis.analysis.summary}</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 4. Explicit Non-Destructive Machine Transfers */}
      <div className="case-panel p-3 flex flex-col gap-2.5">
        <div>
          <div className="text-xs font-display font-bold">
            Transferencia Explícita entre Máquinas y Formatos (No Destructiva)
          </div>
          <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
            Genera una nueva cinta destino independiente con trazabilidad completa sin destruir el soporte original.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
          <label style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
            Máquina destino
            <select
              data-testid="transfer-target-machine-select"
              value={transferTargetMachineId}
              onChange={(e) => setTransferTargetMachineId(e.target.value as MachineId)}
              className="case-select mt-1 w-full px-2 py-1.5 text-xs"
            >
              {registeredMachines.map((m) => (
                <option key={m.machineId} value={m.machineId}>
                  {formatChronologicalMachineMenuLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <label style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
            Etiqueta cinta resultante (opcional)
            <input
              type="text"
              value={transferLabel}
              placeholder="Ej. Transferencia a 246"
              onChange={(e) => setTransferLabel(e.target.value)}
              className="case-input mt-1 w-full px-2 py-1 text-xs"
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-[11px] font-mono cursor-pointer">
          <input
            type="checkbox"
            checked={mountTransferResult}
            onChange={(e) => setMountTransferResult(e.target.checked)}
          />
          <span>Montar automáticamente la cinta transferida al finalizar</span>
        </label>

        <div className="flex flex-col gap-1.5">
          {transferAvailability
            .filter((proc) => proc.id !== 'permanent-reference-copy')
            .map((proc) => (
              <div
                key={proc.id}
                className="case-panel-soft p-2 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold">{proc.label}</div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px]">
                    {proc.supported ? proc.description : proc.reasonIfUnsupported ?? proc.description}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid={`transfer-exec-${proc.id}`}
                  disabled={!proc.supported}
                  onClick={() => {
                    const res = onExecuteTransfer(proc.id, {
                      targetMachineId: transferTargetMachineId,
                      label: transferLabel.trim() || undefined,
                      mountResult: mountTransferResult,
                    });
                    if (res.provenance) setLastProvenance(res.provenance);
                    onStatusMessage?.(
                      res.ok
                        ? `Transferencia "${proc.label}" completada (${res.provenance?.trackMapping.length ?? 0} pistas mapeadas).`
                        : res.error ?? 'No se pudo completar la transferencia.'
                    );
                  }}
                  className="case-drawn-btn-accent px-2.5 py-1 text-[11px] font-mono font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  Ejecutar
                </button>
              </div>
            ))}
        </div>

        {lastProvenance && (
          <div
            data-testid="transfer-provenance-card"
            style={{ borderColor: 'var(--case-ok)' }}
            className="case-panel-soft p-2 border text-[10.5px] font-mono tabular-nums"
          >
            Última transferencia: {lastProvenance.procedure} · {lastProvenance.sourceMachineId} →{' '}
            {lastProvenance.targetMachineId} · Mapeo{' '}
            {lastProvenance.trackMapping.map((m) => `P${m.sourceTrack}→P${m.targetTrack}`).join(', ')}
          </div>
        )}
      </div>

      {/* 5. Opt-In Experimental Compatibility Lab */}
      <div
        style={{
          borderColor: experimentalLabConfig.enabled ? 'var(--case-accent)' : 'var(--case-border-muted)',
        }}
        className="case-panel p-3 border-[1.5px] flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-display font-bold">
              Laboratorio de Compatibilidad Experimental (Opt-In)
            </div>
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
              Separado del funcionamiento normal de cada máquina. Permite experimentar con desplazamiento físico de cabezales, azimut, velocidad libre, EQ y NR sobre cintas incompatibles o cruzadas.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="toggle-experimental-lab-btn"
              aria-pressed={experimentalLabConfig.enabled}
              onClick={() =>
                onUpdateExperimentalLab({ enabled: !experimentalLabConfig.enabled })
              }
              style={
                experimentalLabConfig.enabled
                  ? {
                      backgroundColor: 'var(--case-accent)',
                      color: 'var(--case-accent-ink)',
                      borderColor: 'var(--case-border)',
                    }
                  : undefined
              }
              className="case-drawn-btn px-3 py-1 text-xs font-mono font-bold cursor-pointer whitespace-nowrap"
            >
              {experimentalLabConfig.enabled ? 'LAB ACTIVO' : 'Activar Laboratorio'}
            </button>
            <button
              type="button"
              data-testid="reset-experimental-lab-btn"
              onClick={() => onUpdateExperimentalLab(DEFAULT_EXPERIMENTAL_LAB_CONFIG)}
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer whitespace-nowrap"
            >
              Restablecer
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px] font-mono tabular-nums">
          <label className="flex flex-col gap-1">
            <span>
              Desplaz. cabezal: {experimentalLabConfig.virtualHeadOffsetMm >= 0 ? '+' : ''}
              {experimentalLabConfig.virtualHeadOffsetMm.toFixed(2)} mm
            </span>
            <input
              type="range"
              min={-2.5}
              max={2.5}
              step={0.05}
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.virtualHeadOffsetMm}
              onChange={(e) =>
                onUpdateExperimentalLab({ virtualHeadOffsetMm: Number(e.target.value) })
              }
            />
          </label>

          <label className="flex flex-col gap-1">
            <span>
              Ancho cabezal:{' '}
              {experimentalLabConfig.virtualHeadWidthMm === 0
                ? 'Nativo'
                : `${experimentalLabConfig.virtualHeadWidthMm.toFixed(2)} mm`}
            </span>
            <input
              type="range"
              min={0}
              max={2.0}
              step={0.05}
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.virtualHeadWidthMm}
              onChange={(e) =>
                onUpdateExperimentalLab({ virtualHeadWidthMm: Number(e.target.value) })
              }
            />
          </label>

          <label className="flex flex-col gap-1">
            <span>
              Azimut virtual: {experimentalLabConfig.virtualAzimuthOffsetDeg >= 0 ? '+' : ''}
              {experimentalLabConfig.virtualAzimuthOffsetDeg.toFixed(2)}°
            </span>
            <input
              type="range"
              min={-3.0}
              max={3.0}
              step={0.1}
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.virtualAzimuthOffsetDeg}
              onChange={(e) =>
                onUpdateExperimentalLab({ virtualAzimuthOffsetDeg: Number(e.target.value) })
              }
            />
          </label>

          <label className="flex flex-col gap-1">
            <span>
              Diafonía adyacente: {Math.round(experimentalLabConfig.crossTrackSpilloverGain * 100)}%
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.crossTrackSpilloverGain}
              onChange={(e) =>
                onUpdateExperimentalLab({ crossTrackSpilloverGain: Number(e.target.value) })
              }
            />
          </label>

          <label className="flex flex-col gap-1">
            <span>
              Velocidad override:{' '}
              {experimentalLabConfig.speedOverrideRatio === 0
                ? 'Física real'
                : `×${experimentalLabConfig.speedOverrideRatio.toFixed(2)}`}
            </span>
            <input
              type="range"
              min={0}
              max={2.5}
              step={0.05}
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.speedOverrideRatio}
              onChange={(e) =>
                onUpdateExperimentalLab({ speedOverrideRatio: Number(e.target.value) })
              }
            />
          </label>

          <label className="flex flex-col gap-1">
            <span>
              Trim magnético: {experimentalLabConfig.magneticResponseTrimDb >= 0 ? '+' : ''}
              {experimentalLabConfig.magneticResponseTrimDb.toFixed(1)} dB
            </span>
            <input
              type="range"
              min={-12}
              max={12}
              step={0.5}
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.magneticResponseTrimDb}
              onChange={(e) =>
                onUpdateExperimentalLab({ magneticResponseTrimDb: Number(e.target.value) })
              }
            />
          </label>

          <label className="flex flex-col gap-1">
            <span>EQ lectura (µs)</span>
            <select
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.eqMicrosecondsOverride ?? 'auto'}
              onChange={(e) => {
                const v = e.target.value;
                onUpdateExperimentalLab({
                  eqMicrosecondsOverride: v === '70' ? 70 : v === '120' ? 120 : null,
                });
              }}
              className="case-select px-2 py-1 text-xs"
            >
              <option value="auto">Nativa de máquina</option>
              <option value="70">70 µs (CrO₂ / Type II)</option>
              <option value="120">120 µs (Ferric / Type I)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span>Decodificador NR Lab</span>
            <select
              disabled={!experimentalLabConfig.enabled}
              value={experimentalLabConfig.nrDecodeOverride}
              onChange={(e) =>
                onUpdateExperimentalLab({
                  nrDecodeOverride: e.target.value as ExperimentalLabConfig['nrDecodeOverride'],
                })
              }
              className="case-select px-2 py-1 text-xs"
            >
              <option value="machine-default">Nativo de máquina</option>
              <option value="bypass">Sin NR (Bypass)</option>
              <option value="dbx-type-ii">DBX Type II</option>
              <option value="dolby-b">Dolby B</option>
              <option value="dolby-c">Dolby C</option>
            </select>
          </label>
        </div>
      </div>
    </div>
  );
};
