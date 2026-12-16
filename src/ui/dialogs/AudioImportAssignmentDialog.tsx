import React from 'react';
import type { DecodedAudioFile } from '../../audio/AudioFileDecoder';
import {
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resolveSessionSampleRate,
  type SessionSampleRate,
} from '../../audio/AudioStandard';

export type ChannelAudioImportDialogState =
  | {
      mode: 'stereo';
      leftChannel: 1 | 2 | 3 | 4;
      rightChannel: 1 | 2 | 3 | 4;
      decoded: DecodedAudioFile;
    }
  | {
      mode: 'mono-overwrite';
      targetChannel: 1 | 2 | 3 | 4;
      decoded: DecodedAudioFile;
    };

interface AudioImportAssignmentDialogProps {
  state: ChannelAudioImportDialogState | null;
  targetSampleRate?: SessionSampleRate | number;
  tracksHasAudio: readonly [boolean, boolean, boolean, boolean];
  onSelectRightChannel: (rightChannel: 1 | 2 | 3 | 4) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

const ALL_CHANNELS: readonly (1 | 2 | 3 | 4)[] = [1, 2, 3, 4];

function formatDurationText(sampleCount: number, sampleRate: number): string {
  if (sampleRate <= 0 || sampleCount <= 0) return '0.0 s';
  const sec = sampleCount / sampleRate;
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(0).padStart(2, '0');
  return `${m}:${s}`;
}

export const AudioImportAssignmentDialog: React.FC<AudioImportAssignmentDialogProps> = ({
  state,
  targetSampleRate = PROJECT_SAMPLE_RATE,
  tracksHasAudio,
  onSelectRightChannel,
  onConfirm,
  onCancel,
}) => {
  if (!state) return null;

  const decoded = state.decoded;
  const resolvedTargetRate = resolveSessionSampleRate(targetSampleRate, PROJECT_SAMPLE_RATE);
  const srcKhz = Math.round((decoded.sampleRate / 1000) * 10) / 10;
  const targetKhz = Math.round((resolvedTargetRate / 1000) * 10) / 10;
  const srBadge =
    Math.abs(decoded.sampleRate - resolvedTargetRate) < 0.5
      ? `${targetKhz} kHz`
      : `${srcKhz} → ${targetKhz} kHz`;
  const durationLabel = formatDurationText(
    decoded.channelData[0]?.length ?? 0,
    decoded.sampleRate
  );

  if (state.mode === 'mono-overwrite') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="audio-import-dialog-title"
        style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
      >
        <div
          style={{ color: 'var(--case-ink)', borderColor: 'var(--case-danger)' }}
          className="case-chassis w-full max-w-md p-5"
        >
          <h2
            id="audio-import-dialog-title"
            style={{ color: 'var(--case-danger)' }}
            className="text-base font-display font-bold"
          >
            Reemplazar audio en CH {state.targetChannel}
          </h2>

          <div
            style={{ color: 'var(--case-ink-muted)', borderColor: 'var(--case-border-muted)' }}
            className="mt-2 px-2.5 py-1.5 border rounded-[3px] text-[11px] font-mono flex flex-wrap gap-x-2 gap-y-0.5"
          >
            <span className="font-bold truncate max-w-[230px]">{decoded.fileName}</span>
            <span>·</span>
            <span>{decoded.format.toUpperCase()}</span>
            <span>·</span>
            <span>MONO</span>
            <span>·</span>
            <span>
              {srBadge} / {PROJECT_PCM_BIT_DEPTH}-bit PCM
            </span>
            <span>·</span>
            <span>{durationLabel}</span>
          </div>

          <p className="mt-3 text-sm leading-relaxed">
            El canal <strong>CH {state.targetChannel}</strong> ya contiene audio grabado. Si
            continuás, su contenido anterior será reemplazado por este archivo.
          </p>

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              data-testid="audio-import-cancel-btn"
              onClick={onCancel}
              className="case-drawn-btn px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid="audio-import-confirm-btn"
              onClick={onConfirm}
              style={{
                backgroundColor: 'var(--case-danger)',
                color: 'var(--case-danger-ink)',
                borderColor: 'var(--case-border)',
              }}
              className="px-4 py-2 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
            >
              Reemplazar audio
            </button>
          </div>
        </div>
      </div>
    );
  }

  const leftOccupied = tracksHasAudio[state.leftChannel - 1];
  const rightOccupied = tracksHasAudio[state.rightChannel - 1];
  const anyOverwrite = leftOccupied || rightOccupied;
  const sameChannelInvalid = state.rightChannel === state.leftChannel;

  const occupiedNames: string[] = [];
  if (leftOccupied) occupiedNames.push(`CH ${state.leftChannel} (canal L)`);
  if (rightOccupied && state.rightChannel !== state.leftChannel) {
    occupiedNames.push(`CH ${state.rightChannel} (canal R)`);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="audio-import-dialog-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-lg p-5"
      >
        <h2
          id="audio-import-dialog-title"
          className="text-base font-display font-bold"
        >
          Importar archivo estéreo (L / R separados)
        </h2>

        <div
          style={{ color: 'var(--case-ink-muted)', borderColor: 'var(--case-border-muted)' }}
          className="mt-2 px-2.5 py-1.5 border rounded-[3px] text-[11px] font-mono flex flex-wrap gap-x-2 gap-y-0.5"
        >
          <span className="font-bold truncate max-w-[240px]">{decoded.fileName}</span>
          <span>·</span>
          <span>{decoded.format.toUpperCase()}</span>
          <span>·</span>
          <span>ESTÉREO (2 canales independientes)</span>
          <span>·</span>
          <span>
            {srBadge} / {PROJECT_PCM_BIT_DEPTH}-bit PCM
          </span>
          <span>·</span>
          <span>{durationLabel}</span>
        </div>

        <p className="mt-3 text-sm font-semibold leading-relaxed">
          El canal L se abrirá en CH {state.leftChannel}. ¿En qué canal querés abrir el canal R?
        </p>

        <div className="mt-3 grid grid-cols-4 gap-2">
          {ALL_CHANNELS.map((ch) => {
            const isLeft = ch === state.leftChannel;
            const isSelectedRight = !isLeft && state.rightChannel === ch;
            const hasAudio = tracksHasAudio[ch - 1];

            return (
              <button
                key={ch}
                type="button"
                disabled={isLeft}
                aria-disabled={isLeft}
                aria-pressed={isSelectedRight}
                data-testid={`stereo-r-target-ch-${ch}`}
                onClick={() => {
                  if (!isLeft) onSelectRightChannel(ch);
                }}
                style={
                  isLeft
                    ? {
                        backgroundColor: 'var(--case-well)',
                        color: 'var(--case-well-muted)',
                        borderColor: 'var(--case-border-muted)',
                      }
                    : isSelectedRight
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : undefined
                }
                className={`px-2 py-2 border-[1.5px] rounded-[3px] flex flex-col items-center gap-0.5 text-center ${
                  isLeft
                    ? 'opacity-70 cursor-not-allowed'
                    : isSelectedRight
                    ? 'cursor-pointer font-bold'
                    : 'case-drawn-btn cursor-pointer'
                }`}
              >
                <span className="text-xs font-mono font-bold">CH {ch}</span>
                <span className="text-[9.5px] font-mono leading-tight">
                  {isLeft ? 'Canal L (fijo)' : isSelectedRight ? 'Canal R' : 'Disponible'}
                </span>
                {hasAudio && (
                  <span
                    style={{
                      color: isSelectedRight ? 'var(--case-accent-ink)' : 'var(--case-danger)',
                    }}
                    className="text-[9px] font-mono font-bold leading-none mt-0.5"
                  >
                    Con audio
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <p style={{ color: 'var(--case-ink-muted)' }} className="mt-2.5 text-[11px] font-mono">
          Asignación: <strong>CH {state.leftChannel}</strong> recibirá exclusivamente L ·{' '}
          <strong>CH {state.rightChannel}</strong> recibirá exclusivamente R (sin mezcla ni
          duplicación).
        </p>

        {anyOverwrite && (
          <div
            role="alert"
            data-testid="audio-import-overwrite-warning"
            style={{
              backgroundColor: 'var(--case-panel-2)',
              borderColor: 'var(--case-danger)',
              color: 'var(--case-danger)',
            }}
            className="mt-3 px-3 py-2 rounded-[3px] border text-xs font-sans leading-snug"
          >
            <strong>Advertencia de reemplazo:</strong> {occupiedNames.join(' y ')} ya{' '}
            {occupiedNames.length > 1 ? 'contienen' : 'contiene'} audio grabado. Al confirmar,{' '}
            {occupiedNames.length > 1 ? 'sus contenidos anteriores serán reemplazados' : 'su contenido anterior será reemplazado'}.
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            data-testid="audio-import-cancel-btn"
            onClick={onCancel}
            className="case-drawn-btn px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={sameChannelInvalid}
            data-testid="audio-import-confirm-btn"
            onClick={onConfirm}
            style={
              anyOverwrite
                ? {
                    backgroundColor: 'var(--case-danger)',
                    color: 'var(--case-danger-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`px-4 py-2 text-xs font-bold ${
              anyOverwrite ? 'border-[1.5px] rounded-[3px]' : 'case-drawn-btn-accent'
            } ${sameChannelInvalid ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
          >
            {anyOverwrite ? 'Reemplazar e importar' : 'Confirmar importación'}
          </button>
        </div>
      </div>
    </div>
  );
};
