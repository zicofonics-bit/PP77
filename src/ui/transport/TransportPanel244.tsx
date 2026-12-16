import React from 'react';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TransportSnapshot, TransportStateName } from '../../session/Session';

interface TransportPanel244Props {
  transport: TransportSnapshot;
  pedalArmed: boolean;
  recordingError: string | null;
  loopEnabled?: boolean;
  loopError?: string | null;
  hardwareConfig?: PortastudioHardwareConfig;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onRecordReady: () => void;
  onRecordOrPunchIn: () => void;
  onToggleLoop?: () => void;
  onZeroReturn?: () => void;
  onSetMemory?: () => void;
  onClearMemory?: () => void;
  onSearchMemory?: () => void;
  onChangeZeroReturnMode?: (mode: 'stop' | 'play') => void;
  onToggleRehearsal?: (enabled: boolean) => void;
}

const STATE_LABELS: Record<TransportStateName, string> = {
  STOP: 'STOP',
  PLAY: 'PLAY',
  RECORD: 'RECORD',
  RECORD_READY: 'REC READY',
  RECORD_PAUSE: 'REC PAUSE',
  PAUSE: 'PAUSE',
  FAST_FORWARD: 'FF >>',
  REWIND: '<< REW',
  ZERO_RETURN: 'ZERO RET',
  SEARCH_MEMORY: 'SEARCH MEM',
  STARTING: 'ARRANQUE',
  DECELERATING: 'FRENANDO',
  BRAKING: 'FRENO',
  SETTLING: 'ESTABILIZANDO',
};

export const TransportPanel244: React.FC<TransportPanel244Props> = React.memo(({
  transport,
  pedalArmed,
  recordingError,
  loopEnabled = false,
  loopError = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onPlay,
  onStop,
  onPause,
  onRewind,
  onFastForward,
  onRecordReady,
  onRecordOrPunchIn,
  onToggleLoop,
  onZeroReturn,
  onSetMemory,
  onClearMemory,
  onSearchMemory,
  onChangeZeroReturnMode,
  onToggleRehearsal,
}) => {
  const s = transport.state;
  const isPlaying = s === 'PLAY' || s === 'STARTING' || s === 'SETTLING';
  const isRec = s === 'RECORD';
  const isRecReady = s === 'RECORD_READY' || s === 'RECORD_PAUSE';
  const isPause = s === 'PAUSE' || s === 'RECORD_PAUSE';
  const isTeac144 = hardwareConfig.identity.machineId === 'teac-144';
  const isFostex250 = hardwareConfig.identity.machineId === 'fostex-250';
  const has246Autolocator =
    Boolean(hardwareConfig.controls.hasMemorySearch) ||
    Boolean(hardwareConfig.controls.hasZeroReturnPlayMode) ||
    Boolean(hardwareConfig.controls.hasRehearsalRepeat);
  const hasMemory =
    transport.memoryMeters !== undefined && transport.memoryMeters !== null;
  const zeroReturnMode = transport.zeroReturnMode ?? 'stop';
  const rehearsalEnabled = Boolean(transport.rehearsalEnabled);
  const keyClass = isTeac144 ? 'piano-key' : 'transport-key';
  const pressedClass = isTeac144 ? 'piano-key-pressed' : 'transport-key-pressed';

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge rounded-[4px] border-[1.5px] px-1.5 py-[2px] flex flex-col gap-[2px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1.5">
          <span
            style={{ color: 'var(--case-ink)' }}
            className="text-[8.5px] font-display font-bold tracking-wider"
          >
            {isTeac144
              ? 'TRANSPORTE MECÁNICO'
              : isFostex250
              ? 'TRANSPORTE SERVO · CAPSTAN + CARRETE'
              : 'TRANSPORTE SERVO'}
          </span>
          <span
            style={{
              color: isRec
                ? 'var(--case-danger)'
                : isRecReady
                ? 'var(--case-accent)'
                : isPlaying
                ? 'var(--case-ok)'
                : 'var(--case-ink-muted)',
            }}
            className="text-[8.5px] font-mono font-bold tabular-nums"
          >
            {STATE_LABELS[s]}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {onToggleLoop && (
            <button
              type="button"
              data-testid="transport-loop-btn"
              aria-pressed={loopEnabled}
              onClick={onToggleLoop}
              disabled={isRec || isRecReady}
              title={
                isRec || isRecReady
                  ? 'LOOP solo disponible en modo reproducción'
                  : loopEnabled
                  ? 'Desactivar LOOP de reproducción (volver a reproducción normal)'
                  : 'Activar bucle de reproducción entre IN y OUT'
              }
              style={
                loopEnabled
                  ? {
                      backgroundColor: 'var(--case-ok)',
                      color: 'var(--case-ok-ink)',
                      borderColor: 'var(--case-border)',
                    }
                  : isRec || isRecReady
                  ? {
                      backgroundColor: 'var(--case-btn-disabled-bg)',
                      color: 'var(--case-btn-disabled-ink)',
                      borderColor: 'var(--case-border-muted)',
                    }
                  : undefined
              }
              className={`px-1.5 py-0 text-[8px] font-mono font-bold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap inline-flex items-center gap-1 leading-tight ${
                loopEnabled
                  ? 'cursor-pointer'
                  : isRec || isRecReady
                  ? 'cursor-not-allowed'
                  : 'case-drawn-btn cursor-pointer'
              }`}
            >
              <span
                className={`inline-block w-1.5 h-1.5 rounded-full ${
                  loopEnabled ? 'bg-current' : 'bg-current opacity-35'
                }`}
              />
              {loopEnabled ? 'LOOP ON' : 'LOOP'}
            </button>
          )}

          <button
            type="button"
            onClick={onRecordReady}
            disabled={isPlaying || isRec}
            style={
              isRecReady
                ? {
                    backgroundColor: 'var(--case-accent)',
                    color: 'var(--case-accent-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : isPlaying || isRec
                ? {
                    backgroundColor: 'var(--case-btn-disabled-bg)',
                    color: 'var(--case-btn-disabled-ink)',
                    borderColor: 'var(--case-border-muted)',
                  }
                : undefined
            }
            className={`px-1.5 py-0 text-[8px] font-mono font-semibold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap leading-tight ${
              isRecReady
                ? 'cursor-pointer'
                : isPlaying || isRec
                ? 'cursor-not-allowed'
                : 'case-drawn-btn cursor-pointer'
            }`}
          >
            {isRecReady ? 'REC READY Activo' : 'Armar REC READY'}
          </button>

          {hardwareConfig.controls.hasRemotePunchPedal && (
            <button
              type="button"
              data-testid="transport-pedal-punch-btn"
              onClick={onRecordOrPunchIn}
              title="Pedal remoto de Punch In / Punch Out (atajo [P] o MIDI Sustain CC64)"
              style={
                isRec
                  ? {
                      backgroundColor: 'var(--case-danger)',
                      color: 'var(--case-danger-ink)',
                      borderColor: 'var(--case-border)',
                    }
                  : undefined
              }
              className={`px-1.5 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border-[1.5px] cursor-pointer whitespace-nowrap leading-tight ${
                isRec ? '' : 'case-drawn-btn'
              }`}
            >
              {pedalArmed ? 'Pedal [P] / MIDI' : 'Pedal [P]'}
            </button>
          )}
          {!hardwareConfig.controls.hasRemotePunchPedal && (
            <span
              style={{ color: 'var(--case-ink-muted)' }}
              className="text-[8px] font-mono whitespace-nowrap hidden xl:inline"
            >
              {isTeac144 ? 'Punch [P]' : pedalArmed ? 'Pedal [P] / MIDI' : 'Pedal off'}
            </span>
          )}
        </div>
      </div>

      {/* Physical 6-key + Punch-In Transport Deck (Compact Single Line) */}
      <div className="grid grid-cols-6 gap-1">
        <button
          type="button"
          onClick={onRewind}
          style={
            s === 'REWIND'
              ? {
                  backgroundColor: 'var(--case-accent-2)',
                  color: 'var(--case-accent-2-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: 'var(--case-btn-ink)',
                }
          }
          className={`${keyClass} py-[2px] px-0.5 font-display font-bold text-[8.5px] sm:text-[9px] tracking-wide whitespace-nowrap truncate cursor-pointer leading-tight ${
            s === 'REWIND' ? pressedClass : ''
          }`}
        >
          &lt;&lt; REW
        </button>

        <button
          type="button"
          onClick={onStop}
          style={
            s === 'STOP'
              ? {
                  backgroundColor: 'var(--case-well)',
                  color: 'var(--case-well-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: 'var(--case-btn-ink)',
                }
          }
          className={`${keyClass} py-[2px] px-0.5 font-display font-bold text-[8.5px] sm:text-[9px] tracking-wide whitespace-nowrap truncate cursor-pointer leading-tight ${
            s === 'STOP' ? pressedClass : ''
          }`}
        >
          STOP
        </button>

        <button
          type="button"
          onClick={onPlay}
          style={
            isPlaying
              ? {
                  backgroundColor: 'var(--case-ok)',
                  color: 'var(--case-ok-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: isFostex250 ? 'var(--case-btn-ink)' : '#86efac',
                }
          }
          className={`${keyClass} py-[2px] px-0.5 font-display font-bold text-[8.5px] sm:text-[9px] tracking-wide whitespace-nowrap truncate cursor-pointer leading-tight ${
            isPlaying ? pressedClass : ''
          }`}
        >
          PLAY
        </button>

        <button
          type="button"
          onClick={onFastForward}
          style={
            s === 'FAST_FORWARD'
              ? {
                  backgroundColor: 'var(--case-accent-2)',
                  color: 'var(--case-accent-2-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: 'var(--case-btn-ink)',
                }
          }
          className={`${keyClass} py-[2px] px-0.5 font-display font-bold text-[8.5px] sm:text-[9px] tracking-wide whitespace-nowrap truncate cursor-pointer leading-tight ${
            s === 'FAST_FORWARD' ? pressedClass : ''
          }`}
        >
          FF &gt;&gt;
        </button>

        <button
          type="button"
          onClick={onPause}
          style={
            isPause
              ? {
                  backgroundColor: 'var(--case-accent)',
                  color: 'var(--case-accent-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: isFostex250 ? 'var(--case-btn-ink)' : '#fdba74',
                }
          }
          className={`${keyClass} py-[2px] px-0.5 font-display font-bold text-[8.5px] sm:text-[9px] tracking-wide whitespace-nowrap truncate cursor-pointer leading-tight ${
            isPause ? pressedClass : ''
          }`}
        >
          PAUSE
        </button>

        <button
          type="button"
          onClick={onRecordOrPunchIn}
          style={
            isRec
              ? {
                  backgroundColor: 'var(--case-danger)',
                  color: 'var(--case-danger-ink)',
                }
              : isRecReady
              ? {
                  backgroundColor: 'var(--case-accent)',
                  color: 'var(--case-accent-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: isFostex250 ? '#f26126' : '#fca5a5',
                }
          }
          className={`${keyClass} py-[2px] px-0.5 font-display font-bold text-[8.5px] sm:text-[9px] tracking-wide whitespace-nowrap truncate cursor-pointer leading-tight ${
            isRec ? pressedClass : ''
          }`}
        >
          {isRec ? '● PUNCH OUT' : isPlaying ? '● PUNCH IN' : '● REC'}
        </button>
      </div>

      {has246Autolocator && (
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="pt-[1px] border-t flex flex-wrap xl:flex-nowrap items-center justify-between gap-0.5 text-[7px] font-mono leading-tight"
        >
          <div className="flex flex-wrap items-center gap-0.5">
            {hardwareConfig.controls.hasMemorySearch && onSetMemory && (
              <button
                type="button"
                data-testid="transport-mem-set-btn"
                onClick={onSetMemory}
                title="Guardar posición actual en Memory"
                className="case-drawn-btn px-1.5 py-0 font-bold cursor-pointer"
              >
                MEM SET
              </button>
            )}
            {hardwareConfig.controls.hasMemorySearch && onClearMemory && hasMemory && (
              <button
                type="button"
                data-testid="transport-mem-clr-btn"
                onClick={onClearMemory}
                title="Borrar punto Memory"
                className="case-drawn-btn px-1 py-0 font-bold cursor-pointer"
              >
                CLR
              </button>
            )}
            {hardwareConfig.controls.hasMemorySearch && onSearchMemory && (
              <button
                type="button"
                data-testid="transport-search-mem-btn"
                disabled={!hasMemory}
                onClick={onSearchMemory}
                style={
                  s === 'SEARCH_MEMORY'
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : undefined
                }
                title={
                  hasMemory
                    ? `Buscar posición Memory (${transport.memoryMeters?.toFixed(2)} m)`
                    : 'Fijá primero un punto con MEM SET'
                }
                className={`px-1.5 py-0 font-bold rounded-[2px] border ${
                  s === 'SEARCH_MEMORY'
                    ? 'cursor-pointer'
                    : hasMemory
                    ? 'case-drawn-btn cursor-pointer'
                    : 'opacity-45 cursor-not-allowed case-drawn-btn'
                }`}
              >
                SEARCH {hasMemory ? `(${transport.memoryMeters?.toFixed(1)}m)` : ''}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {hardwareConfig.controls.hasZeroReturnPlayMode && onChangeZeroReturnMode && (
              <button
                type="button"
                data-testid="transport-rtz-mode-btn"
                onClick={() =>
                  onChangeZeroReturnMode(zeroReturnMode === 'stop' ? 'play' : 'stop')
                }
                title="Modo al llegar a Zero Return / Memory: STOP o PLAY"
                className="case-drawn-btn px-1.5 py-0 font-bold cursor-pointer"
              >
                RTZ → {zeroReturnMode.toUpperCase()}
              </button>
            )}
            {onZeroReturn && hardwareConfig.controls.hasZeroReturnPlayMode && (
              <button
                type="button"
                data-testid="transport-rtz-go-btn"
                onClick={onZeroReturn}
                style={
                  s === 'ZERO_RETURN'
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : undefined
                }
                className={`px-1.5 py-0 font-bold rounded-[2px] border cursor-pointer ${
                  s === 'ZERO_RETURN' ? '' : 'case-drawn-btn'
                }`}
              >
                RTZ
              </button>
            )}
            {hardwareConfig.controls.hasRehearsalRepeat && onToggleRehearsal && (
              <button
                type="button"
                data-testid="transport-rehearsal-btn"
                aria-pressed={rehearsalEnabled}
                onClick={() => onToggleRehearsal(!rehearsalEnabled)}
                style={
                  rehearsalEnabled
                    ? {
                        backgroundColor: 'var(--case-ok)',
                        color: 'var(--case-ok-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : undefined
                }
                title="Repetición automática entre puntos Memory / Zero Return"
                className={`px-1.5 py-0 font-bold rounded-[2px] border cursor-pointer ${
                  rehearsalEnabled ? '' : 'case-drawn-btn'
                }`}
              >
                REHEARSAL {rehearsalEnabled ? 'ON' : 'OFF'}
              </button>
            )}
          </div>
        </div>
      )}

      {(recordingError || loopError) && (
        <div
          data-testid={loopError && !recordingError ? 'transport-loop-error' : undefined}
          style={{
            backgroundColor: 'var(--case-danger)',
            color: 'var(--case-danger-ink)',
            borderColor: 'var(--case-border)',
          }}
          className="text-[10px] font-sans font-medium px-2 py-0.5 rounded-[2px] border"
        >
          {recordingError ?? loopError}
        </div>
      )}
    </div>
  );
});
