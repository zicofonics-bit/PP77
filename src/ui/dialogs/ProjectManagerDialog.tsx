import React, { useEffect, useState } from 'react';
import {
  getSessionSampleRateInfo,
  SESSION_SAMPLE_RATES,
  type SessionSampleRate,
} from '../../audio/AudioStandard';
import type { CassetteLengthCode } from '../../cassette/CassetteFormat';
import { TAPE_PROFILES, type TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import type { MachineId } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import {
  formatChronologicalMachineMenuLabel,
  listRegisteredMachines,
} from '../../machines/MachineRegistry';
import {
  isFileSystemDirectoryPickerSupported,
  type ProjectOpenInspection,
  type StoredLocalProjectRecord,
} from '../../session/ProjectManager';

export type ProjectDialogMode = 'new' | 'open';

export interface ActiveProjectUiState {
  projectId: string;
  name: string;
  storageMode: 'directory' | 'indexeddb' | 'portable';
  directoryName: string | null;
  autosaveEnabled: boolean;
  dirty: boolean;
  lastSavedAtIso: string | null;
  lastBackupAtIso: string | null;
  lastBackupStatusNote: string | null;
}

interface ProjectManagerDialogProps {
  open: boolean;
  initialMode: ProjectDialogMode;
  activeProject: ActiveProjectUiState;
  activeMachineId: MachineId;
  activeSampleRate: SessionSampleRate;
  hardwareConfig: PortastudioHardwareConfig;
  isTransportBusy: boolean;
  localProjects: StoredLocalProjectRecord[];
  lastInspectionReport: ProjectOpenInspection | null;
  onClose: () => void;
  onRefreshLocalProjects: () => Promise<void> | void;
  onCreateNewProject: (params: {
    name: string;
    machineId: MachineId;
    sampleRate: SessionSampleRate;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
    seedDemo: boolean;
    pickDirectory: boolean;
  }) => Promise<void>;
  onSaveCurrentProject: (options?: { createBackup?: boolean; pickDirectoryIfUnlinked?: boolean }) => Promise<void>;
  onSaveProjectCopy: (newName: string, useDirectory: boolean) => Promise<void>;
  onToggleAutosave: (enabled: boolean) => void;
  onOpenFromDirectory: () => Promise<void>;
  onImportPortableBundleFile: (file: File) => Promise<void>;
  onExportPortableBundle: () => Promise<void>;
  onOpenLocalProject: (projectId: string, backupId?: string) => Promise<void>;
  onDeleteLocalProject: (projectId: string) => Promise<void>;
}

export const ProjectManagerDialog: React.FC<ProjectManagerDialogProps> = ({
  open,
  initialMode,
  activeProject,
  activeMachineId,
  activeSampleRate,
  hardwareConfig,
  isTransportBusy,
  localProjects,
  lastInspectionReport,
  onClose,
  onRefreshLocalProjects,
  onCreateNewProject,
  onSaveCurrentProject,
  onSaveProjectCopy,
  onToggleAutosave,
  onOpenFromDirectory,
  onImportPortableBundleFile,
  onExportPortableBundle,
  onOpenLocalProject,
  onDeleteLocalProject,
}) => {
  const [mode, setMode] = useState<ProjectDialogMode>(initialMode);
  const [projectName, setProjectName] = useState(`Proyecto ${hardwareConfig.identity.shortName}`);
  const [selectedMachineId, setSelectedMachineId] = useState<MachineId>(activeMachineId);
  const [selectedRate, setSelectedRate] = useState<SessionSampleRate>(activeSampleRate);
  const [selectedFormulation, setSelectedFormulation] = useState<TapeFormulationId>(
    hardwareConfig.cassette.recommendedFormulations[0] ?? 'tdk-sa'
  );
  const [selectedLength, setSelectedLength] = useState<CassetteLengthCode>(
    hardwareConfig.cassette.defaultLengthCode
  );
  const [seedDemo, setSeedDemo] = useState(false);
  const [pickDirectoryOnCreate, setPickDirectoryOnCreate] = useState(false);
  const [copyName, setCopyName] = useState(`${activeProject.name} (Copia)`);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setSelectedMachineId(activeMachineId);
    setSelectedRate(activeSampleRate);
    setCopyName(`${activeProject.name} (Copia)`);
    setStatusMessage(null);
    setErrorMessage(null);
    void onRefreshLocalProjects();
  }, [open, initialMode, activeMachineId, activeSampleRate, activeProject.name, onRefreshLocalProjects]);

  if (!open) return null;

  const availableMachines = listRegisteredMachines();
  const fsaSupported = isFileSystemDirectoryPickerSupported();

  const runAction = async (fn: () => Promise<void>, successNote?: string) => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await fn();
      if (successNote) setStatusMessage(successNote);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Error ejecutando operación de proyecto.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-manager-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-4xl p-5 max-h-[92vh] overflow-y-auto"
      >
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b"
        >
          <div>
            <h2 id="project-manager-title" className="text-base font-display font-bold">
              Gestión de Proyectos C.A.S.E.
            </h2>
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
              Estructura en disco: Audio/Track_01..04.wav (PCM 24-bit) · Session/Proyecto.case · Backups/
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="project-tab-new"
              aria-pressed={mode === 'new'}
              onClick={() => setMode('new')}
              style={
                mode === 'new'
                  ? {
                      backgroundColor: 'var(--case-accent-2)',
                      color: 'var(--case-accent-2-ink)',
                      borderColor: 'var(--case-accent-2)',
                    }
                  : undefined
              }
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
            >
              Nuevo proyecto
            </button>
            <button
              type="button"
              data-testid="project-tab-open"
              aria-pressed={mode === 'open'}
              onClick={() => setMode('open')}
              style={
                mode === 'open'
                  ? {
                      backgroundColor: 'var(--case-accent-2)',
                      color: 'var(--case-accent-2-ink)',
                      borderColor: 'var(--case-accent-2)',
                    }
                  : undefined
              }
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
            >
              Abrir / Guardar / Respaldos
            </button>
            <button
              type="button"
              onClick={onClose}
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>

        {errorMessage && (
          <div
            role="alert"
            style={{
              borderColor: 'var(--case-danger)',
              backgroundColor: 'var(--case-panel-2)',
              color: 'var(--case-danger)',
            }}
            className="mt-3 p-2.5 border rounded-[4px] text-xs font-mono"
          >
            {errorMessage}
          </div>
        )}

        {statusMessage && (
          <div
            style={{
              borderColor: 'var(--case-ok)',
              backgroundColor: 'var(--case-panel-2)',
              color: 'var(--case-ink)',
            }}
            className="mt-3 p-2.5 border rounded-[4px] text-xs font-mono"
          >
            {statusMessage}
          </div>
        )}

        {lastInspectionReport &&
          (lastInspectionReport.missingAudioTracks.length > 0 ||
            lastInspectionReport.missingDevices.length > 0) && (
            <div
              data-testid="project-open-warnings"
              role="alert"
              style={{
                borderColor: 'var(--case-accent-2)',
                backgroundColor: 'var(--case-panel-2)',
              }}
              className="mt-3 p-3 border rounded-[4px] text-xs flex flex-col gap-1.5"
            >
              <div className="font-display font-bold">
                Verificación no destructiva al abrir proyecto ({lastInspectionReport.manifest.name})
              </div>
              {lastInspectionReport.missingAudioTracks.length > 0 && (
                <div className="font-mono text-[11px]" style={{ color: 'var(--case-danger)' }}>
                  Archivos de pista faltantes o dañados:{' '}
                  {lastInspectionReport.missingAudioTracks
                    .map((t) => `${t.relativePath} (${t.reason})`)
                    .join(' · ')}
                </div>
              )}
              {lastInspectionReport.missingDevices.length > 0 && (
                <div className="font-mono text-[11px]">
                  Dispositivos físicos ausentes (asignación preservada sin reemplazar):{' '}
                  {lastInspectionReport.missingDevices
                    .map(
                      (d) =>
                        `CH ${d.channelNumber} → "${d.deviceLabel}" (Entrada física ${d.physicalChannel})`
                    )
                    .join(' · ')}
                </div>
              )}
            </div>
          )}

        {mode === 'new' && (
          <div className="mt-3 case-panel p-4 flex flex-col gap-3 text-xs">
            <div className="font-display font-bold text-sm">
              Crear Nuevo Proyecto Multipista
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="font-mono text-[10px]" style={{ color: 'var(--case-ink-muted)' }}>
                  NOMBRE DEL PROYECTO
                </span>
                <input
                  type="text"
                  data-testid="project-name-input"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  className="case-input px-2.5 py-1.5 text-xs font-mono"
                  placeholder="Ej: Sesion_Demo_CATE144"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-mono text-[10px]" style={{ color: 'var(--case-ink-muted)' }}>
                  MODELO DE PORTAESTUDIO
                </span>
                <select
                  data-testid="project-machine-select"
                  value={selectedMachineId}
                  onChange={(e) => setSelectedMachineId(e.target.value as MachineId)}
                  className="case-select px-2.5 py-1.5 text-xs font-sans font-semibold"
                >
                  {availableMachines.map((m) => (
                    <option key={m.machineId} value={m.machineId}>
                      {formatChronologicalMachineMenuLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="font-mono text-[10px]" style={{ color: 'var(--case-ink-muted)' }}>
                FRECUENCIA DE MUESTREO DEL PROYECTO (DSP / GRABACIÓN / WAV 24-BIT)
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {SESSION_SAMPLE_RATES.map((sr) => {
                  const info = getSessionSampleRateInfo(sr);
                  const active = selectedRate === sr;
                  return (
                    <button
                      key={sr}
                      type="button"
                      data-testid={`project-sr-${sr}`}
                      aria-pressed={active}
                      onClick={() => setSelectedRate(sr)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent-2)',
                              color: 'var(--case-accent-2-ink)',
                              borderColor: 'var(--case-accent-2)',
                            }
                          : undefined
                      }
                      className="case-drawn-btn p-2.5 text-left flex flex-col gap-0.5 cursor-pointer"
                    >
                      <span className="font-mono font-bold text-xs">
                        {info.title} · {info.modeLabel}
                      </span>
                      <span className="text-[10.5px] opacity-85">{info.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="flex flex-col gap-1">
                <span className="font-mono text-[10px]" style={{ color: 'var(--case-ink-muted)' }}>
                  FORMULACIÓN DE CINTA
                </span>
                <select
                  value={selectedFormulation}
                  onChange={(e) => setSelectedFormulation(e.target.value as TapeFormulationId)}
                  className="case-select px-2 py-1.5 text-xs font-mono"
                >
                  {Object.values(TAPE_PROFILES).map((prof) => (
                    <option key={prof.id} value={prof.id}>
                      {prof.displayName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-mono text-[10px]" style={{ color: 'var(--case-ink-muted)' }}>
                  DURACIÓN DEL CASSETTE
                </span>
                <select
                  value={selectedLength}
                  onChange={(e) => setSelectedLength(e.target.value as CassetteLengthCode)}
                  className="case-select px-2 py-1.5 text-xs font-mono"
                >
                  {(['C-30', 'C-46', 'C-60', 'C-90'] as CassetteLengthCode[]).map((len) => (
                    <option key={len} value={len}>
                      {len}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-col justify-end gap-1.5">
                <label className="flex items-center gap-2 font-mono text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={seedDemo}
                    onChange={(e) => setSeedDemo(e.target.checked)}
                  />
                  Incluir pistas demo de ejemplo
                </label>
                {fsaSupported && (
                  <label className="flex items-center gap-2 font-mono text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pickDirectoryOnCreate}
                      onChange={(e) => setPickDirectoryOnCreate(e.target.checked)}
                    />
                    Elegir carpeta en disco al crear
                  </label>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--case-border-muted)]">
              <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] font-mono">
                {isTransportBusy
                  ? 'Detené reproducción o grabación antes de crear un nuevo proyecto.'
                  : 'Mantiene tus asignaciones físicas actuales y crea pistas limpias.'}
              </span>
              <button
                type="button"
                data-testid="confirm-new-project-btn"
                disabled={busy || isTransportBusy || !projectName.trim()}
                onClick={() =>
                  void runAction(async () => {
                    await onCreateNewProject({
                      name: projectName.trim(),
                      machineId: selectedMachineId,
                      sampleRate: selectedRate,
                      formulationId: selectedFormulation,
                      lengthCode: selectedLength,
                      seedDemo,
                      pickDirectory: pickDirectoryOnCreate,
                    });
                  }, 'Proyecto nuevo creado y guardado correctamente.')
                }
                className="case-drawn-btn-accent px-3 py-1.5 text-xs font-display font-bold cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Creando...' : 'Crear proyecto'}
              </button>
            </div>
          </div>
        )}

        {mode === 'open' && (
          <div className="mt-3 flex flex-col gap-3 text-xs">
            {/* Active Project Status & Save Actions */}
            <div className="case-panel p-3 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-display font-bold text-sm">
                    Proyecto activo: {activeProject.name}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10.5px]">
                    Modo: {activeProject.storageMode === 'directory' ? `Carpeta (${activeProject.directoryName ?? 'vinculada'})` : 'Almacenamiento local (IndexedDB)'} ·{' '}
                    {getSessionSampleRateInfo(activeSampleRate).title} ·{' '}
                    {activeProject.dirty ? 'Cambios sin guardar' : 'Al día'}
                    {activeProject.lastSavedAtIso
                      ? ` · Guardado ${new Date(activeProject.lastSavedAtIso).toLocaleTimeString()}`
                      : ''}
                  </div>
                  {activeProject.lastBackupStatusNote && (
                    <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
                      Respaldo: {activeProject.lastBackupStatusNote}
                    </div>
                  )}
                </div>

                <label className="flex items-center gap-1.5 font-mono text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={activeProject.autosaveEnabled}
                    onChange={(e) => onToggleAutosave(e.target.checked)}
                  />
                  Autosave (30 s)
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="save-project-btn"
                  disabled={busy}
                  onClick={() =>
                    void runAction(
                      () => onSaveCurrentProject({ createBackup: true, pickDirectoryIfUnlinked: false }),
                      'Proyecto y pistas WAV 24-bit guardados.'
                    )
                  }
                  className="case-drawn-btn-accent px-3 py-1 text-xs font-display font-bold cursor-pointer disabled:opacity-50"
                >
                  Guardar proyecto
                </button>
                {fsaSupported && (
                  <button
                    type="button"
                    data-testid="save-project-folder-btn"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        () => onSaveCurrentProject({ createBackup: true, pickDirectoryIfUnlinked: true }),
                        'Proyecto guardado en carpeta del sistema (Audio/Session/Backups).'
                      )
                    }
                    className="case-drawn-btn px-2.5 py-1 text-xs font-mono font-bold cursor-pointer disabled:opacity-50"
                  >
                    Vincular / Guardar en carpeta
                  </button>
                )}
                <button
                  type="button"
                  data-testid="export-portable-project-btn"
                  disabled={busy}
                  onClick={() =>
                    void runAction(
                      () => onExportPortableBundle(),
                      'Paquete portable .caseproj.json exportado.'
                    )
                  }
                  className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer disabled:opacity-50"
                >
                  Exportar .caseproj.json
                </button>
              </div>

              {/* Save Copy As */}
              <div
                style={{ borderColor: 'var(--case-border-muted)' }}
                className="pt-2 border-t flex flex-wrap items-center gap-2"
              >
                <span className="font-mono text-[10.5px]" style={{ color: 'var(--case-ink-muted)' }}>
                  Guardar copia como:
                </span>
                <input
                  type="text"
                  data-testid="save-copy-name-input"
                  value={copyName}
                  onChange={(e) => setCopyName(e.target.value)}
                  className="case-input px-2 py-1 text-xs font-mono flex-1 min-w-[180px]"
                />
                <button
                  type="button"
                  data-testid="save-copy-btn"
                  disabled={busy || !copyName.trim()}
                  onClick={() =>
                    void runAction(
                      () => onSaveProjectCopy(copyName.trim(), false),
                      `Copia independiente "${copyName.trim()}" guardada.`
                    )
                  }
                  className="case-drawn-btn px-2.5 py-1 text-xs font-mono font-bold cursor-pointer disabled:opacity-50"
                >
                  Guardar copia local
                </button>
                {fsaSupported && (
                  <button
                    type="button"
                    disabled={busy || !copyName.trim()}
                    onClick={() =>
                      void runAction(
                        () => onSaveProjectCopy(copyName.trim(), true),
                        `Copia independiente "${copyName.trim()}" guardada en nueva carpeta.`
                      )
                    }
                    className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer disabled:opacity-50"
                  >
                    Guardar copia en carpeta
                  </button>
                )}
              </div>
            </div>

            {/* Open Existing Project */}
            <div className="case-panel p-3 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-display font-bold text-sm">
                  Abrir Proyecto Existente o Restaurar Respaldo
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {fsaSupported && (
                    <button
                      type="button"
                      data-testid="open-project-folder-btn"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() => onOpenFromDirectory())
                      }
                      className="case-drawn-btn-accent px-2.5 py-1 text-xs font-mono font-bold cursor-pointer disabled:opacity-50"
                    >
                      Abrir carpeta de proyecto
                    </button>
                  )}
                  <label className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer">
                    Importar .caseproj.json
                    <input
                      type="file"
                      accept=".json,.caseproj.json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) {
                          void runAction(() => onImportPortableBundleFile(file));
                        }
                      }}
                    />
                  </label>
                </div>
              </div>

              {localProjects.length === 0 ? (
                <p style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[11px]">
                  No hay proyectos guardados aún en el almacenamiento local del navegador. Guardá el proyecto actual o abrí una carpeta.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {localProjects.map((proj) => (
                    <div
                      key={proj.projectId}
                      style={{ borderColor: 'var(--case-border-muted)' }}
                      className="case-panel-soft p-2.5 border flex flex-col gap-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-mono font-bold text-xs">
                            {proj.name}{' '}
                            <span style={{ color: 'var(--case-ink-muted)' }} className="font-normal">
                              ({proj.machineId} · {proj.sampleRate / 1000} kHz)
                            </span>
                          </div>
                          <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
                            Actualizado: {new Date(proj.updatedAtIso).toLocaleString()} ·{' '}
                            {proj.backups.length} respaldo(s)
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () => onOpenLocalProject(proj.projectId),
                                `Proyecto "${proj.name}" cargado.`
                              )
                            }
                            className="case-drawn-btn-accent px-2 py-0.5 text-[10.5px] font-mono font-bold cursor-pointer"
                          >
                            Abrir
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runAction(() => onDeleteLocalProject(proj.projectId))
                            }
                            className="case-drawn-btn px-2 py-0.5 text-[10.5px] font-mono cursor-pointer"
                          >
                            Eliminar
                          </button>
                        </div>
                      </div>

                      {proj.backups.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--case-border-muted)]">
                          <span style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
                            Respaldos:
                          </span>
                          {proj.backups.slice(-4).reverse().map((b) => (
                            <button
                              key={b.entry.id}
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  () => onOpenLocalProject(proj.projectId, b.entry.id),
                                  `Respaldo ${new Date(b.entry.createdAtIso).toLocaleTimeString()} restaurado.`
                                )
                              }
                              className="case-drawn-btn px-1.5 py-0.5 text-[10px] font-mono cursor-pointer"
                            >
                              {new Date(b.entry.createdAtIso).toLocaleTimeString()} ({b.entry.sampleRate / 1000}k)
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
