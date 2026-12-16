import React, { useState } from 'react';
import { RecordingMode } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { SessionOperation } from '../../session/Session';
import { TrackState } from '../../session/Track';

interface BounceDialogProps {
  open: boolean;
  tracks: readonly TrackState[];
  recordingMode: RecordingMode;
  history: readonly SessionOperation[];
  hardwareConfig?: PortastudioHardwareConfig;
  onClose: () => void;
  onExecuteBounce: (sourceIndices: number[], targetIndex: 0 | 1 | 2 | 3) => { ok: boolean; error?: string };
}

export const BounceDialog: React.FC<BounceDialogProps> = ({
  open,
  tracks,
  recordingMode,
  history,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onClose,
  onExecuteBounce,
}) => {
  const firstFree = tracks.findIndex((t) => t.recordings.length === 0);
  const [targetTrack, setTargetTrack] = useState<0 | 1 | 2 | 3>(
    (firstFree >= 0 ? firstFree : 3) as 0 | 1 | 2 | 3
  );
  const [selectedSources, setSelectedSources] = useState<number[]>(() =>
    tracks.map((t, i) => (t.recordings.length > 0 && i !== (firstFree >= 0 ? firstFree : 3) ? i : -1)).filter((i) => i >= 0)
  );
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!open) return null;

  const bounceCount = history.filter((h) => h.type === 'bounce').length;
  const maxBounces = hardwareConfig.recording.maxBouncesPerSession ?? 3;
  const isCutecMr402 = hardwareConfig.identity.machineId === 'cutec-mr402';
  const nrLabel =
    hardwareConfig.noiseReduction.system === 'dolby-c'
      ? 'Dolby C Type II'
      : hardwareConfig.noiseReduction.system === 'dolby-b'
      ? 'Dolby B'
      : hardwareConfig.noiseReduction.system === 'dbx-type-ii'
      ? 'DBX Type II'
      : 'cinta Type II CrO₂ (sin reducción de ruido)';

  const toggleSource = (idx: number) => {
    if (idx === targetTrack) return;
    setSelectedSources((prev) =>
      prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]
    );
  };

  const handleBounce = () => {
    const res = onExecuteBounce(selectedSources, targetTrack);
    if (!res.ok) {
      setFeedback(res.error ?? 'No se pudo completar el bounce.');
      return;
    }
    setFeedback(`Bounce magnético completado en Pista ${targetTrack + 1}.`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bounce-dialog-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-lg p-5"
      >
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex items-center justify-between pb-3 border-b"
        >
          <h2 id="bounce-dialog-title" className="text-base font-display font-bold">
            Bounce Magnético (Ping-Pong) · {hardwareConfig.identity.shortName}
          </h2>
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-xs font-mono tabular-nums"
          >
            Usos en sesión: {bounceCount} / {maxBounces}
          </span>
        </div>

        <p style={{ color: 'var(--case-ink-muted)' }} className="mt-3 text-xs leading-relaxed">
          {isCutecMr402
            ? 'Suma las pistas en estado SEND (con sus controles OUTPUT LEVEL) hacia la pista destino en RECORD mediante el bus SEND interno sin Dolby/dbx, aplicando compensación automática de agudos.'
            : `Reproduce las pistas origen por el mixer, decodifica ${nrLabel}, suma en el bus analógico, vuelve a codificar (${nrLabel}) y graba físicamente en una pista libre.`}
        </p>

        {isCutecMr402 && (
          <div
            style={{
              backgroundColor: 'var(--case-panel)',
              borderColor: 'var(--case-accent)',
              color: 'var(--case-ink)',
            }}
            className="mt-2.5 p-2.5 rounded-[3px] border text-[11px] font-mono leading-snug"
          >
            <strong style={{ color: 'var(--case-accent)' }}>
              Ruta SEND → RECORD CUTEC MR402 (1983):
            </strong>{' '}
            Incluye compensación automática de agudos para contrarrestar la pérdida de brillo
            multigeneración sin NR (existencia <strong>VERIFIED</strong>, E&amp;MM jun. 1983; curva
            exacta <strong>APPROXIMATION</strong>: high-shelf 5,2 kHz +3,0 dB).
          </div>
        )}

        {hardwareConfig.identity.machineId === 'fostex-x15' && (
          <div
            style={{
              backgroundColor: 'var(--case-panel)',
              borderColor: 'var(--case-accent)',
              color: 'var(--case-ink)',
            }}
            className="mt-2.5 p-2.5 rounded-[3px] border text-[11px] font-mono leading-snug"
          >
            <strong style={{ color: 'var(--case-accent)' }}>Ruta Ping-Pong Fostex X-15 (4×2):</strong>{' '}
            Las pistas origen se mezclan en <strong>MONMIX (GAIN/PAN)</strong> hacia{' '}
            <strong>REMIX</strong>; Canal A graba Pista 1 o 3 y Canal B graba Pista 2 o 4. En este
            bounce guiado se mantiene el GAIN MONMIX de la pista destino en 0 para evitar la
            realimentación real de la máquina.
          </div>
        )}

        {recordingMode !== 'sync' && (
          <div
            style={{
              backgroundColor: 'var(--case-panel)',
              borderColor: 'var(--case-accent)',
              color: 'var(--case-accent)',
            }}
            className="mt-3 p-2.5 rounded-[3px] border-[1.5px] text-xs font-mono"
          >
            Cambiá el selector principal a modo SYNC para habilitar el bounce entre pistas.
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <span className="block text-[11px] font-display font-bold mb-2">
              Pistas de origen
            </span>
            <div className="flex flex-col gap-1.5">
              {tracks.map((tr, idx) => {
                const hasData = tr.recordings.length > 0;
                const checked = selectedSources.includes(idx);
                const disabled = idx === targetTrack || !hasData;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleSource(idx)}
                    style={
                      disabled
                        ? {
                            backgroundColor: 'var(--case-btn-disabled-bg)',
                            color: 'var(--case-btn-disabled-ink)',
                            borderColor: 'var(--case-border-muted)',
                          }
                        : checked
                        ? {
                            backgroundColor: 'var(--case-ok)',
                            color: 'var(--case-ok-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`${
                      !disabled && !checked ? 'case-drawn-btn' : 'border-[1.5px] rounded-[3px]'
                    } px-3 py-1.5 text-left text-xs font-mono flex items-center justify-between ${
                      disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer font-semibold'
                    }`}
                  >
                    <span>Pista {tr.id}</span>
                    <span>{hasData ? `Gen ${tr.recordings[0].generation}` : 'Vacía'}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="block text-[11px] font-display font-bold mb-2">
              Pista destino (libre)
            </span>
            <div className="flex flex-col gap-1.5">
              {tracks.map((tr, idx) => {
                const isFree = tr.recordings.length === 0;
                const selected = targetTrack === idx;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    disabled={!isFree}
                    onClick={() => {
                      setTargetTrack(idx as 0 | 1 | 2 | 3);
                      setSelectedSources((prev) => prev.filter((x) => x !== idx));
                    }}
                    style={
                      !isFree
                        ? {
                            backgroundColor: 'var(--case-btn-disabled-bg)',
                            color: 'var(--case-btn-disabled-ink)',
                            borderColor: 'var(--case-border-muted)',
                          }
                        : undefined
                    }
                    className={`${
                      !isFree
                        ? 'border-[1.5px] rounded-[3px] cursor-not-allowed opacity-70'
                        : selected
                        ? 'case-drawn-btn-accent font-bold cursor-pointer'
                        : 'case-drawn-btn cursor-pointer'
                    } px-3 py-1.5 text-left text-xs font-mono flex items-center justify-between`}
                  >
                    <span>Pista {tr.id}</span>
                    <span>{isFree ? 'Libre' : 'Ocupada'}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {feedback && (
          <p
            style={{ color: 'var(--case-accent)' }}
            className="case-panel mt-3 text-xs font-mono px-3 py-2"
          >
            {feedback}
          </p>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="case-drawn-btn px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Cerrar
          </button>
          <button
            type="button"
            disabled={recordingMode !== 'sync' || selectedSources.length === 0 || bounceCount >= maxBounces}
            onClick={handleBounce}
            className="case-drawn-btn-accent px-4 py-2 text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Ejecutar Bounce
          </button>
        </div>
      </div>
    </div>
  );
};
