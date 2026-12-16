import React from 'react';

interface ConfirmFourChEraseModalProps {
  open: boolean;
  message: string;
  onCancel: () => void;
  onConfirmEraseAndRecord: () => void;
}

export const ConfirmFourChEraseModal: React.FC<ConfirmFourChEraseModalProps> = ({
  open,
  message,
  onCancel,
  onConfirmEraseAndRecord,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="four-ch-erase-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)', borderColor: 'var(--case-danger)' }}
        className="case-chassis w-full max-w-md p-5"
      >
        <h2
          id="four-ch-erase-title"
          style={{ color: 'var(--case-danger)' }}
          className="text-base font-display font-bold"
        >
          Confirmar borrado destructivo (4 CH REC)
        </h2>
        <p className="mt-2 text-sm leading-relaxed">{message}</p>
        <p style={{ color: 'var(--case-ink-muted)' }} className="mt-2 text-xs font-mono">
          En el CATSAM 244, el modo 4 CH REC graba directo 1→1, 2→2, 3→3, 4→4 sin overdubbing y activa el cabezal de borrado en las cuatro pistas.
        </p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="case-drawn-btn px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirmEraseAndRecord}
            style={{
              backgroundColor: 'var(--case-danger)',
              color: 'var(--case-danger-ink)',
              borderColor: 'var(--case-border)',
            }}
            className="px-4 py-2 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
          >
            Borrar 4 pistas y grabar
          </button>
        </div>
      </div>
    </div>
  );
};
