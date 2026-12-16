import React, { useEffect, useRef, useState } from 'react';
import { CassetteState, TransferProvenanceRecord } from '../../cassette/Cassette';
import { CassetteLengthCode } from '../../cassette/CassetteFormat';
import { parsePortableCassettePackage, StoredCassetteBundle } from '../../cassette/CassetteLibrary';
import type {
  ExperimentalLabConfig,
  TapeCompatibilityAnalysis,
  TransferProcedureAvailability,
  TransferProcedureId,
} from '../../cassette/TapeCompatibility';
import type { PhysicalHeadCouplerSnapshot } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import {
  SELECTABLE_TAPE_FORMULATIONS,
  TAPE_PROFILES,
  TapeFormulationId,
} from '../../dsp/tape/TapeProfiles';
import type { Clarion5500SystemSessionExtension } from '../../machines/clarion5500/Clarion5500Types';
import type { MachineId, SignalArchitectureSpec } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  getSessionSampleRateInfo,
  resolveSessionSampleRate,
  SESSION_SAMPLE_RATES,
  SessionSampleRate,
} from '../../audio/AudioStandard';
import { sanitizeCaseAutomationState } from '../../session/CaseAutomation';
import { Tascam244Session } from '../../session/Session';
import {
  deleteCassetteFromLibrary,
  deleteSessionFromDb,
  exportPortableSessionPackage,
  getCassetteFromLibrary,
  listLibraryCassettes,
  listMixdownVersionsFromDb,
  listSessionsFromDb,
  parsePortableSessionPackage,
  saveCassetteToLibrary,
  saveMixdownVersionToDb,
  saveSessionToDb,
} from '../../session/SessionPersistence';
import { CompatibilityLabPanel } from './CompatibilityLabPanel';

export type CassetteSessionDialogTab = 'cassettes' | 'sessions' | 'compat-lab';

interface CassetteSessionDialogProps {
  open: boolean;
  initialTab?: CassetteSessionDialogTab;
  currentSession: Tascam244Session;
  currentCassette: CassetteState;
  currentSecondaryCassette?: CassetteState | null;
  hardwareConfig?: PortastudioHardwareConfig;
  signalArchitecture?: SignalArchitectureSpec;
  compatibility?: TapeCompatibilityAnalysis;
  transferAvailability?: readonly TransferProcedureAvailability[];
  experimentalLabConfig?: ExperimentalLabConfig;
  headCouplerSnapshot?: PhysicalHeadCouplerSnapshot | null;
  getCurrentCassetteBundle: () => StoredCassetteBundle;
  getCurrentSecondaryCassetteBundle?: () => StoredCassetteBundle | undefined;
  getCanonicalPermanentReferenceBundle?: () => StoredCassetteBundle;
  exportCurrentCassetteJson: () => string;
  onClose: () => void;
  onInsertNewBlankCassette: (params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }) => void;
  onInsertCassetteBundle: (bundle: StoredCassetteBundle) => { ok: boolean; error?: string };
  onSetCassetteWriteProtected?: (protectedFlag: boolean) => { ok: boolean; error?: string };
  onSetSecondaryCassetteWriteProtected?: (protectedFlag: boolean) => { ok: boolean; error?: string };
  onLoadFullSession: (
    session: Tascam244Session,
    bundle?: StoredCassetteBundle,
    secondaryBundle?: StoredCassetteBundle
  ) => void;
  onResetToDemo: () => void;
  onRecallPermanentReference?: (sourceMachineId?: MachineId) => {
    ok: boolean;
    error?: string;
    compatibility?: TapeCompatibilityAnalysis;
  };
  onDuplicatePermanentReference?: (newLabel?: string) => {
    ok: boolean;
    error?: string;
  };
  onExecuteTransfer?: (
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
  onUpdateExperimentalLab?: (patch: Partial<ExperimentalLabConfig>) => void;
  onAnalyzeExternalBundle?: (bundle: StoredCassetteBundle) => TapeCompatibilityAnalysis;
  onDuplicateSession?: (title?: string) => Promise<Tascam244Session>;
  isTransportBusy?: boolean;
  onCreateNewSession?: (params: {
    title: string;
    sampleRate: SessionSampleRate;
    seedDemo: boolean;
  }) => Promise<Tascam244Session>;
  onChangeSessionSampleRate?: (
    targetRate: SessionSampleRate,
    options?: { createBackupCassette?: boolean }
  ) => Promise<{
    ok: boolean;
    previousSampleRate: SessionSampleRate;
    sampleRate: SessionSampleRate;
    backupCassetteId?: string;
    error?: string;
  }>;
  audioBackendStatus?: {
    backend: string;
    deviceSampleRate: number;
    projectSampleRate: SessionSampleRate;
    srcActive: boolean;
    sampleRateMismatchWarning: string | null;
  };
}

export const CassetteSessionDialog: React.FC<CassetteSessionDialogProps> = ({
  open,
  initialTab = 'cassettes',
  currentSession,
  currentCassette,
  currentSecondaryCassette = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  signalArchitecture,
  compatibility,
  transferAvailability = [],
  experimentalLabConfig,
  headCouplerSnapshot = null,
  getCurrentCassetteBundle,
  getCurrentSecondaryCassetteBundle,
  getCanonicalPermanentReferenceBundle,
  exportCurrentCassetteJson,
  onClose,
  onInsertNewBlankCassette,
  onInsertCassetteBundle,
  onSetCassetteWriteProtected,
  onSetSecondaryCassetteWriteProtected,
  onLoadFullSession,
  onResetToDemo,
  onRecallPermanentReference,
  onDuplicatePermanentReference,
  onExecuteTransfer,
  onUpdateExperimentalLab,
  onAnalyzeExternalBundle,
  onDuplicateSession,
  isTransportBusy = false,
  onCreateNewSession,
  onChangeSessionSampleRate,
  audioBackendStatus,
}) => {
  const [tab, setTab] = useState<CassetteSessionDialogTab>(initialTab);
  const [cassettes, setCassettes] = useState<StoredCassetteBundle[]>([]);
  const [sessions, setSessions] = useState<Tascam244Session[]>([]);
  const [newLabel, setNewLabel] = useState('Cinta Nueva');
  const [newFormulation, setNewFormulation] = useState<TapeFormulationId>('tdk-sa');
  const [newLength, setNewLength] = useState<CassetteLengthCode>('C-60');
  const [sessionTitle, setSessionTitle] = useState(currentSession.productionMetadata.title);
  const [newSessionTitle, setNewSessionTitle] = useState('');
  const [newSessionSampleRate, setNewSessionSampleRate] = useState<SessionSampleRate>(
    resolveSessionSampleRate(currentSession.sampleRate)
  );
  const [newSessionSeedDemo, setNewSessionSeedDemo] = useState(true);
  const [backupBeforeRateChange, setBackupBeforeRateChange] = useState(true);
  const [isRateConverting, setIsRateConverting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const cassetteImportRef = useRef<HTMLInputElement>(null);
  const sessionImportRef = useRef<HTMLInputElement>(null);

  const refreshLists = async (activeTab: CassetteSessionDialogTab = tab) => {
    if (typeof indexedDB === 'undefined') return;
    try {
      let [casList, sessList, existingRef] = await Promise.all([
        listLibraryCassettes(),
        listSessionsFromDb(),
        getCassetteFromLibrary('cas-ref-permanent-1982-tascam-246'),
      ]);
      const shouldHydrateCanonicalRef =
        hardwareConfig.identity.machineId === 'tascam-246' &&
        (activeTab === 'cassettes' || activeTab === 'compat-lab');
      if (
        shouldHydrateCanonicalRef &&
        getCanonicalPermanentReferenceBundle &&
        !existingRef &&
        !casList.some((c) => c.state.isPermanentReference && c.state.originMachineId === 'tascam-246')
      ) {
        const canonical = getCanonicalPermanentReferenceBundle();
        await saveCassetteToLibrary(canonical);
        casList = await listLibraryCassettes();
      }
      setCassettes(casList);
      setSessions(sessList);
    } catch {
      // ignore IndexedDB unavailability in private/sandbox contexts
    }
  };

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSessionTitle(currentSession.productionMetadata.title);
    setNewSessionSampleRate(resolveSessionSampleRate(currentSession.sampleRate));
    void refreshLists(initialTab);
  }, [open, initialTab, currentSession.productionMetadata.title, currentSession.sampleRate]);

  if (!open) return null;

  const triggerDownload = (filename: string, json: string) => {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSaveCurrentCassette = async () => {
    const bundle = getCurrentCassetteBundle();
    await saveCassetteToLibrary(bundle);
    await refreshLists();
    setStatusMsg(`Cassette "${bundle.state.shellState.label}" guardado en la biblioteca local.`);
  };

  const handleSaveCurrentSession = async () => {
    const bundle = getCurrentCassetteBundle();
    await saveCassetteToLibrary(bundle);
    const secondaryBundle = hardwareConfig.controls.hasSecondaryStereoDeck
      ? getCurrentSecondaryCassetteBundle?.()
      : undefined;
    if (secondaryBundle) {
      await saveCassetteToLibrary(secondaryBundle);
    }
    const existingClarionExt = currentSession.machineExtensions?.['clarion-5500'] as
      | Clarion5500SystemSessionExtension
      | undefined;
    const copy: Tascam244Session = {
      ...currentSession,
      machineExtensions:
        secondaryBundle && existingClarionExt
          ? {
              ...currentSession.machineExtensions,
              'clarion-5500': {
                ...existingClarionExt,
                secondaryCassetteId: secondaryBundle.state.id,
              },
            }
          : currentSession.machineExtensions,
      productionMetadata: {
        ...currentSession.productionMetadata,
        title: sessionTitle.trim() || `Sesión ${hardwareConfig.identity.shortName}`,
      },
    };
    await saveSessionToDb(copy);
    await refreshLists();
    setStatusMsg(
      secondaryBundle
        ? `Sesión "${copy.productionMetadata.title}" guardada junto a los cassettes de XD-5500 y XA-5500.`
        : `Sesión "${copy.productionMetadata.title}" guardada junto a su cassette.`
    );
  };

  const handleDuplicateSession = async () => {
    if (!onDuplicateSession) return;
    const base = sessionTitle.trim() || currentSession.productionMetadata.title || 'Sesión';
    const dupTitle = `${base} (Mezcla alt.)`;
    const dup = await onDuplicateSession(dupTitle);
    setSessionTitle(dup.productionMetadata.title);
    await refreshLists();
    setStatusMsg(
      `Sesión alternativa "${dup.productionMetadata.title}" creada conservando intacto el cassette "${currentCassette.shellState.label}".`
    );
  };

  const handleLoadSession = async (sess: Tascam244Session) => {
    const targetMachineId = resolveMachineHardwareConfig(sess.machineId).resolvedMachineId;
    if (targetMachineId !== hardwareConfig.identity.machineId) {
      const targetName = resolveMachineHardwareConfig(targetMachineId).hardwareConfig.identity.shortName;
      setStatusMsg(
        `Esta sesión pertenece a ${targetName}. Usá "Cambiar portaestudio" en la barra superior para cambiar a ese modelo.`
      );
      return;
    }
    const matching =
      cassettes.find((c) => c.state.id === sess.cassetteId) ??
      ((await getCassetteFromLibrary(sess.cassetteId).catch(() => null)) ?? undefined);
    const secondaryId = (
      sess.machineExtensions?.['clarion-5500'] as Clarion5500SystemSessionExtension | undefined
    )?.secondaryCassetteId;
    const matchingSecondary = secondaryId
      ? cassettes.find((c) => c.state.id === secondaryId) ??
        ((await getCassetteFromLibrary(secondaryId).catch(() => null)) ?? undefined)
      : undefined;
    onLoadFullSession(sess, matching, matchingSecondary);
    setStatusMsg(`Sesión "${sess.productionMetadata.title}" cargada.`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cas-sess-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-3xl p-5 max-h-[90vh] overflow-y-auto"
      >
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex items-center justify-between pb-3 border-b"
        >
          <h2 id="cas-sess-title" className="text-base font-display font-bold">
            Cassettes, Compatibilidad y Sesiones
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
          >
            Cerrar
          </button>
        </div>

        {/* Independent Tabs */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="case-well flex flex-wrap items-center gap-1 p-1">
            <button
              type="button"
              onClick={() => setTab('cassettes')}
              style={
                tab === 'cassettes'
                  ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                  : { color: 'var(--case-well-muted)' }
              }
              className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
            >
              Biblioteca de Cassettes
            </button>
            <button
              type="button"
              onClick={() => setTab('sessions')}
              style={
                tab === 'sessions'
                  ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                  : { color: 'var(--case-well-muted)' }
              }
              className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
            >
              Sesiones de Producción
            </button>
            {compatibility && signalArchitecture && experimentalLabConfig && (
              <button
                type="button"
                data-testid="tab-compat-lab"
                onClick={() => setTab('compat-lab')}
                style={
                  tab === 'compat-lab'
                    ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                    : { color: 'var(--case-well-muted)' }
                }
                className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
              >
                Compatibilidad y Lab
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              onResetToDemo();
              setStatusMsg('Cassette Demo 1982 (TDK SA C-60) cargado.');
            }}
            className="case-drawn-btn px-3 py-1.5 text-xs font-mono font-semibold cursor-pointer"
          >
            Restaurar Demo 1982
          </button>
        </div>

        {tab === 'compat-lab' &&
        compatibility &&
        signalArchitecture &&
        experimentalLabConfig &&
        onRecallPermanentReference &&
        onDuplicatePermanentReference &&
        onExecuteTransfer &&
        onUpdateExperimentalLab ? (
          <CompatibilityLabPanel
            hardwareConfig={hardwareConfig}
            currentCassette={currentCassette}
            signalArchitecture={signalArchitecture}
            compatibility={compatibility}
            transferAvailability={transferAvailability}
            experimentalLabConfig={experimentalLabConfig}
            headCouplerSnapshot={headCouplerSnapshot}
            onRecallPermanentReference={onRecallPermanentReference}
            onDuplicatePermanentReference={onDuplicatePermanentReference}
            onExecuteTransfer={onExecuteTransfer}
            onUpdateExperimentalLab={onUpdateExperimentalLab}
            onAnalyzeExternalBundle={onAnalyzeExternalBundle}
            onStatusMessage={setStatusMsg}
          />
        ) : tab === 'cassettes' ? (
          <div className="mt-4 flex flex-col gap-4">
            {/* Permanent Reference Quick Strip */}
            {(onRecallPermanentReference || onDuplicatePermanentReference) && (
              <div
                style={{
                  borderColor: currentCassette.isPermanentReference
                    ? 'var(--case-accent-2)'
                    : 'var(--case-border-muted)',
                }}
                className="case-panel p-3 border flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <div className="text-xs font-display font-bold">
                    {currentCassette.isPermanentReference
                      ? 'Referencia Permanente (~20 s) Activa — Protegida contra escritura'
                      : 'Referencia Multitrack Permanente (~20 s)'}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
                    {currentCassette.isPermanentReference
                      ? 'La cinta maestra original no se puede borrar ni regrabar. Duplicala para editar.'
                      : 'Montá la grabación de referencia maestra para comparar máquinas y mezclar sin riesgo.'}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {onRecallPermanentReference && (
                    <button
                      type="button"
                      data-testid="quick-recall-permanent-ref-btn"
                      onClick={() => {
                        const res = onRecallPermanentReference();
                        if (res.ok) {
                          void refreshLists('cassettes');
                        }
                        setStatusMsg(
                          res.ok
                            ? 'Referencia permanente (~20 s) montada en modo solo lectura.'
                            : res.error ?? 'Error al montar referencia.'
                        );
                      }}
                      className="case-drawn-btn px-2.5 py-1 text-xs font-mono font-semibold cursor-pointer"
                    >
                      Montar Referencia
                    </button>
                  )}
                  {currentCassette.isPermanentReference && onDuplicatePermanentReference && (
                    <button
                      type="button"
                      data-testid="quick-duplicate-permanent-ref-btn"
                      onClick={() => {
                        const res = onDuplicatePermanentReference();
                        setStatusMsg(
                          res.ok
                            ? 'Copia editable creada en bandeja.'
                            : res.error ?? 'Error al duplicar referencia.'
                        );
                      }}
                      className="case-drawn-btn-accent px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
                    >
                      Duplicar como Copia Editable
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Active Cassette Actions */}
            <div className="case-panel p-3 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold flex flex-wrap items-center gap-2">
                    <span>En bandeja: {currentCassette.shellState.label}</span>
                    {(currentCassette.shellState.writeProtected || currentCassette.isPermanentReference) && (
                      <span
                        data-testid="primary-write-protected-badge"
                        style={{ color: 'var(--case-warn)', borderColor: 'var(--case-border-muted)' }}
                        className="px-1.5 py-0.5 text-[10px] font-mono border rounded-[2px]"
                      >
                        Sólo lectura
                      </span>
                    )}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
                    {TAPE_PROFILES[currentCassette.formulationId]?.shortName ?? currentCassette.formulationId.toUpperCase()} (Type {TAPE_PROFILES[currentCassette.formulationId]?.tapeType ?? 'II'}) · {currentCassette.lengthCode} · {hardwareConfig.identity.shortName} ({hardwareConfig.controls.channelCount} ch · {hardwareConfig.controls.trackCount} pistas)
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onSetCassetteWriteProtected && !currentCassette.isPermanentReference && (
                    <button
                      type="button"
                      data-testid="toggle-primary-write-protect-btn"
                      onClick={() => {
                        const next = !Boolean(currentCassette.shellState.writeProtected);
                        const res = onSetCassetteWriteProtected(next);
                        setStatusMsg(
                          res.ok
                            ? next
                              ? 'Lengüeta de protección activada: cinta en modo sólo lectura.'
                              : 'Lengüeta restaurada: cinta habilitada para grabación.'
                            : res.error ?? 'No se pudo cambiar protección.'
                        );
                      }}
                      className="case-drawn-btn px-2.5 py-1.5 text-xs font-mono cursor-pointer"
                    >
                      {currentCassette.shellState.writeProtected ? 'Habilitar Grabación' : 'Proteger Lengüeta'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSaveCurrentCassette}
                    style={{
                      backgroundColor: 'var(--case-ok)',
                      color: 'var(--case-ok-ink)',
                      borderColor: 'var(--case-border)',
                    }}
                    className="px-3 py-1.5 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                  >
                    Guardar en Biblioteca
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerDownload(
                        `${currentCassette.id}.t244-cassette.json`,
                        exportCurrentCassetteJson()
                      )
                    }
                    className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                  >
                    Exportar .json
                  </button>
                  <input
                    ref={cassetteImportRef}
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      try {
                        const bundle = parsePortableCassettePackage(await file.text());
                        const res = onInsertCassetteBundle(bundle);
                        setStatusMsg(
                          res.ok
                            ? `Cassette "${bundle.state.shellState.label}" insertado.`
                            : res.error ?? 'Formato incompatible.'
                        );
                      } catch (err) {
                        setStatusMsg(err instanceof Error ? err.message : 'Error al importar cassette.');
                      }
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => cassetteImportRef.current?.click()}
                    className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                  >
                    Importar .json
                  </button>
                </div>
              </div>
              {currentSecondaryCassette && (
                <div
                  data-testid="secondary-cassette-status-row"
                  style={{ borderColor: 'var(--case-border-muted)' }}
                  className="pt-2 border-t flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
                >
                  <div>
                    <span className="font-semibold">Deck Estéreo XA-5500 (medio independiente): </span>
                    <span>{currentSecondaryCassette.shellState.label}</span>
                    <span style={{ color: 'var(--case-ink-muted)' }}>
                      {' '}· {TAPE_PROFILES[currentSecondaryCassette.formulationId]?.shortName ?? currentSecondaryCassette.formulationId.toUpperCase()} · {currentSecondaryCassette.lengthCode}
                    </span>
                    {currentSecondaryCassette.shellState.writeProtected && (
                      <span
                        style={{ color: 'var(--case-warn)', borderColor: 'var(--case-border-muted)' }}
                        className="ml-2 px-1.5 py-0.5 text-[10px] border rounded-[2px]"
                      >
                        Sólo lectura
                      </span>
                    )}
                  </div>
                  {onSetSecondaryCassetteWriteProtected && !currentSecondaryCassette.isPermanentReference && (
                    <button
                      type="button"
                      data-testid="toggle-secondary-write-protect-btn"
                      onClick={() => {
                        const next = !Boolean(currentSecondaryCassette.shellState.writeProtected);
                        const res = onSetSecondaryCassetteWriteProtected(next);
                        setStatusMsg(
                          res.ok
                            ? next
                              ? 'Deck XA-5500 protegido contra escritura.'
                              : 'Deck XA-5500 habilitado para grabación.'
                            : res.error ?? 'No se pudo cambiar protección del deck XA-5500.'
                        );
                      }}
                      className="case-drawn-btn px-2 py-1 text-[11px] font-mono cursor-pointer"
                    >
                      {currentSecondaryCassette.shellState.writeProtected ? 'Habilitar Deck XA' : 'Proteger Deck XA'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Insert Blank Cassette */}
            <div className="case-panel p-3">
              <div className="text-xs font-display font-bold mb-2">
                Insertar Cassette Virgen (Type II / Type I)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="sm:col-span-2 text-[11px] font-mono"
                >
                  Etiqueta
                  <input
                    type="text"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    className="case-input mt-1 w-full px-2 py-1.5 text-xs"
                  />
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Formulación
                  <select
                    data-testid="new-cassette-formulation-select"
                    value={newFormulation}
                    onChange={(e) => setNewFormulation(e.target.value as TapeFormulationId)}
                    className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                  >
                    <optgroup label="Type II High Bias (70 µs)">
                      {SELECTABLE_TAPE_FORMULATIONS.filter(
                        (id) => TAPE_PROFILES[id].tapeType === 'II'
                      ).map((id) => (
                        <option key={id} value={id}>
                          {TAPE_PROFILES[id].shortName} (70 µs)
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Type I Normal Bias (120 µs)">
                      {SELECTABLE_TAPE_FORMULATIONS.filter(
                        (id) => TAPE_PROFILES[id].tapeType === 'I'
                      ).map((id) => (
                        <option key={id} value={id}>
                          {TAPE_PROFILES[id].shortName} (120 µs)
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Duración
                  <select
                    value={newLength}
                    onChange={(e) => setNewLength(e.target.value as CassetteLengthCode)}
                    className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                  >
                    {hardwareConfig.controls.hasDualTapeSpeed ? (
                      <>
                        <option value="C-60">C-60 (30m @ 1⅞ / 15m @ 3¾)</option>
                        <option value="C-90">C-90 (45m @ 1⅞ / 22.5m @ 3¾)</option>
                      </>
                    ) : Math.abs(hardwareConfig.tapeSpeed.nominalSpeedIps - 1.875) < 0.05 ? (
                      <>
                        <option value="C-60">C-60 (30 min @ 1⅞ ips)</option>
                        <option value="C-90">C-90 (45 min @ 1⅞ ips)</option>
                      </>
                    ) : (
                      <>
                        <option value="C-60">C-60 (15 min @ 3¾ ips)</option>
                        <option value="C-90">C-90 (22.5 min @ 3¾ ips)</option>
                      </>
                    )}
                  </select>
                </label>
              </div>
              <button
                type="button"
                onClick={() => {
                  onInsertNewBlankCassette({
                    label: newLabel.trim() || 'Cinta Virgen CrO₂',
                    formulationId: newFormulation,
                    lengthCode: newLength,
                  });
                  setStatusMsg(`Cassette virgen "${newLabel}" insertado.`);
                }}
                className="case-drawn-btn-accent mt-2.5 px-3 py-1.5 text-xs font-bold cursor-pointer"
              >
                Insertar Cassette Virgen
              </button>
            </div>

            {/* Saved Cassettes List */}
            <div>
              <div className="text-xs font-display font-bold mb-2">
                Cassettes Guardados ({cassettes.length})
              </div>
              {cassettes.length === 0 ? (
                <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs">
                  No hay cassettes guardados en IndexedDB aún.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {cassettes.map((c) => (
                    <div
                      key={c.state.id}
                      className="case-panel p-2.5 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-semibold">{c.state.shellState.label}</div>
                        <div
                          style={{ color: 'var(--case-ink-muted)' }}
                          className="text-[11px] font-mono tabular-nums"
                        >
                          {c.state.formulationId.toUpperCase()} · {c.state.lengthCode} · {c.chunks.length} bloques de cinta
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const res = onInsertCassetteBundle(c);
                            setStatusMsg(res.ok ? `Cassette "${c.state.shellState.label}" insertado.` : res.error ?? 'Error');
                          }}
                          className="case-drawn-btn-accent px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
                        >
                          Insertar
                        </button>
                        {c.state.isPermanentReference ? (
                          <span
                            style={{ color: 'var(--case-ink-muted)' }}
                            className="px-2 py-1 text-[10px] font-mono"
                          >
                            Protegida
                          </span>
                        ) : (
                          <>
                            {c.state.shellState.writeProtected && (
                              <span
                                style={{ color: 'var(--case-warn)' }}
                                className="px-2 py-1 text-[10px] font-mono"
                              >
                                Sólo lectura
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteCassetteFromLibrary(c.state.id);
                                await refreshLists();
                              }}
                              style={{ color: 'var(--case-danger)' }}
                              className="case-drawn-btn px-2 py-1 text-xs font-mono cursor-pointer"
                            >
                              Borrar
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            {/* Nueva Sesión con selección explícita de FRECUENCIA DE TRABAJO */}
            {onCreateNewSession && (
              <div
                data-testid="new-session-panel"
                className="case-panel p-3 flex flex-col gap-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-display font-bold">
                    Nueva Sesión (Configuración Inicial)
                  </span>
                  <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] font-mono">
                    {hardwareConfig.identity.shortName} · DSP float32 · 24-bit PCM
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 items-end">
                  <label
                    style={{ color: 'var(--case-ink-muted)' }}
                    className="text-[11px] font-mono"
                  >
                    Nombre de nueva sesión
                    <input
                      type="text"
                      data-testid="new-session-title-input"
                      placeholder={`Sesión ${hardwareConfig.identity.shortName}`}
                      value={newSessionTitle}
                      onChange={(e) => setNewSessionTitle(e.target.value)}
                      className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                    />
                  </label>

                  <label className="flex items-center gap-2 text-[11px] font-mono cursor-pointer py-1.5">
                    <input
                      type="checkbox"
                      data-testid="new-session-seed-demo-checkbox"
                      checked={newSessionSeedDemo}
                      onChange={(e) => setNewSessionSeedDemo(e.target.checked)}
                    />
                    <span>Cargar cassette demo multitrack en la nueva sesión</span>
                  </label>
                </div>

                <div>
                  <div
                    style={{ color: 'var(--case-ink-muted)' }}
                    className="text-[10.5px] font-mono font-bold uppercase tracking-wide mb-1.5"
                  >
                    FRECUENCIA DE TRABAJO
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {SESSION_SAMPLE_RATES.map((sr) => {
                      const info = getSessionSampleRateInfo(sr);
                      const isSelected = newSessionSampleRate === sr;
                      return (
                        <button
                          key={sr}
                          type="button"
                          data-testid={`new-session-sr-${sr}`}
                          aria-pressed={isSelected}
                          onClick={() => setNewSessionSampleRate(sr)}
                          style={
                            isSelected
                              ? {
                                  backgroundColor: 'var(--case-accent)',
                                  color: 'var(--case-accent-ink)',
                                  borderColor: 'var(--case-border)',
                                }
                              : {
                                  borderColor: 'var(--case-border-muted)',
                                }
                          }
                          className="case-drawn-btn p-2.5 text-left flex flex-col gap-1 cursor-pointer"
                        >
                          <div className="text-xs font-mono font-bold">{info.title}</div>
                          <div
                            style={{
                              color: isSelected ? 'var(--case-accent-ink)' : 'var(--case-ink-muted)',
                            }}
                            className="text-[10.5px] leading-snug"
                          >
                            {info.description}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] font-mono">
                    {isTransportBusy
                      ? 'Detené el transporte para crear o cambiar de sesión.'
                      : `Seleccionada: ${getSessionSampleRateInfo(newSessionSampleRate).title}`}
                  </span>
                  <button
                    type="button"
                    data-testid="create-new-session-btn"
                    disabled={isTransportBusy}
                    onClick={async () => {
                      try {
                        const created = await onCreateNewSession({
                          title: newSessionTitle.trim(),
                          sampleRate: newSessionSampleRate,
                          seedDemo: newSessionSeedDemo,
                        });
                        setSessionTitle(created.productionMetadata.title);
                        setNewSessionTitle('');
                        await refreshLists();
                        setStatusMsg(
                          `Nueva sesión "${created.productionMetadata.title}" iniciada a ${getSessionSampleRateInfo(resolveSessionSampleRate(created.sampleRate)).title}.`
                        );
                      } catch (err) {
                        setStatusMsg(
                          err instanceof Error ? err.message : 'No se pudo crear la nueva sesión.'
                        );
                      }
                    }}
                    className="case-drawn-btn-accent px-3 py-1.5 text-xs font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Crear Nueva Sesión
                  </button>
                </div>
              </div>
            )}

            <div className="case-panel p-3 flex flex-wrap items-end justify-between gap-2">
              <label
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex-1 min-w-[200px] text-[11px] font-mono"
              >
                Nombre de la sesión
                <input
                  type="text"
                  value={sessionTitle}
                  onChange={(e) => setSessionTitle(e.target.value)}
                  className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveCurrentSession}
                  style={{
                    backgroundColor: 'var(--case-ok)',
                    color: 'var(--case-ok-ink)',
                    borderColor: 'var(--case-border)',
                  }}
                  className="px-3 py-1.5 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                >
                  Guardar Sesión
                </button>
                {onDuplicateSession && (
                  <button
                    type="button"
                    data-testid="duplicate-session-alt-mix-btn"
                    onClick={handleDuplicateSession}
                    className="case-drawn-btn-accent px-3 py-1.5 text-xs font-mono font-bold cursor-pointer"
                    title="Crea una nueva mezcla (consola + ruteo + automatización) compartiendo exactamente la misma cinta física"
                  >
                    Duplicar Sesión (Mezcla Alt.)
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const versions = await listMixdownVersionsFromDb({
                      sessionId: currentSession.id,
                      cassetteId: currentCassette.id,
                    }).catch(() => []);
                    triggerDownload(
                      `${currentSession.id}.t244-session.json`,
                      exportPortableSessionPackage(
                        currentSession,
                        getCurrentCassetteBundle(),
                        getCurrentSecondaryCassetteBundle?.(),
                        versions
                      )
                    );
                    setStatusMsg(
                      versions.length > 0
                        ? `Sesión exportada con ${versions.length} versión(es) de mixdown asociadas.`
                        : 'Sesión exportada.'
                    );
                  }}
                  className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                >
                  Exportar Sesión .json
                </button>
                <input
                  ref={sessionImportRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const pkg = parsePortableSessionPackage(await file.text());
                      const targetMachineId = resolveMachineHardwareConfig(pkg.session.machineId).resolvedMachineId;
                      if (targetMachineId !== hardwareConfig.identity.machineId) {
                        const targetName =
                          resolveMachineHardwareConfig(targetMachineId).hardwareConfig.identity.shortName;
                        setStatusMsg(
                          `La sesión importada pertenece a ${targetName}. Usá "Cambiar portaestudio" en la barra superior para cambiar a ese modelo.`
                        );
                      } else {
                        if (pkg.mixdownVersions && pkg.mixdownVersions.length > 0) {
                          for (const ver of pkg.mixdownVersions) {
                            await saveMixdownVersionToDb(ver).catch(() => {});
                          }
                        }
                        onLoadFullSession(pkg.session, pkg.cassette, pkg.secondaryCassette);
                        setStatusMsg(
                          pkg.mixdownVersions && pkg.mixdownVersions.length > 0
                            ? `Sesión "${pkg.session.productionMetadata.title}" importada con ${pkg.mixdownVersions.length} versión(es) de mixdown.`
                            : `Sesión "${pkg.session.productionMetadata.title}" importada.`
                        );
                      }
                    } catch (err) {
                      setStatusMsg(err instanceof Error ? err.message : 'Error al importar sesión.');
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => sessionImportRef.current?.click()}
                  className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                >
                  Importar Sesión
                </button>
              </div>
            </div>

            {/* 4-Layer C.A.S.E. Storage Separation Overview */}
            <div
              data-testid="session-storage-layers-card"
              className="case-panel p-3 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-display font-bold">
                  Separación de Capas C.A.S.E. (Audio de Cinta No Destructivo)
                </span>
                <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
                  4 capas independientes
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[10.5px] font-mono">
                <div className="case-panel-soft p-2">
                  <div className="font-bold">1. Tape Data (Cinta)</div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="truncate">
                    {currentCassette.shellState.label} · {currentCassette.lengthCode}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {currentSession.tracks.reduce((acc, t) => acc + t.recordings.length, 0)} tomas físicas (intactas)
                  </div>
                </div>
                <div className="case-panel-soft p-2">
                  <div className="font-bold">2. Machine State (Consola)</div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {hardwareConfig.identity.shortName} · {hardwareConfig.controls.channelCount} ch
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {currentSession.universalRouting?.processorSlots.length ?? 0} ranuras FX / ruteo
                  </div>
                </div>
                <div className="case-panel-soft p-2">
                  <div className="font-bold">3. Mix Automation</div>
                  {(() => {
                    const activeAuto = sanitizeCaseAutomationState(currentSession.automation);
                    return (
                      <>
                        <div style={{ color: 'var(--case-ink-muted)' }}>
                          {activeAuto.enabled
                            ? `ACTIVA (${activeAuto.globalMode.toUpperCase()})`
                            : 'INACTIVA'}
                        </div>
                        <div style={{ color: 'var(--case-ink-muted)' }}>
                          {activeAuto.lanes.length} pistas ·{' '}
                          {activeAuto.lanes.reduce((acc, l) => acc + l.points.length, 0)} puntos
                        </div>
                      </>
                    );
                  })()}
                </div>
                <div className="case-panel-soft p-2">
                  <div className="font-bold">4. Frecuencia y Mixdown</div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {getSessionSampleRateInfo(resolveSessionSampleRate(currentSession.sampleRate)).title}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    DSP float32 · PCM 24-bit
                  </div>
                </div>
              </div>
            </div>

            {/* Conversión controlada de frecuencia de la sesión activa */}
            {onChangeSessionSampleRate && (
              <div
                data-testid="session-sample-rate-conversion-panel"
                className="case-panel p-3 flex flex-col gap-2"
              >
                {(() => {
                  const activeRate = resolveSessionSampleRate(currentSession.sampleRate);
                  const activeInfo = getSessionSampleRateInfo(activeRate);
                  const targetRate: SessionSampleRate = activeRate === 44100 ? 48000 : 44100;
                  const targetInfo = getSessionSampleRateInfo(targetRate);
                  const recordedCount = currentSession.tracks.reduce(
                    (acc, t) => acc + t.recordings.length,
                    0
                  );
                  const hwRate = Math.round(audioBackendStatus?.deviceSampleRate ?? activeRate);
                  const isSrcMismatch = Boolean(audioBackendStatus?.srcActive && audioBackendStatus.backend !== 'uninitialized');
                  const canMatchHw = isSrcMismatch && (hwRate === 44100 || hwRate === 48000);
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-display font-bold flex flex-wrap items-center gap-2">
                            <span>Frecuencia Activa de la Sesión: {activeInfo.title}</span>
                            {audioBackendStatus && audioBackendStatus.backend !== 'uninitialized' && (
                              <span
                                data-testid="session-dialog-rate-sync-badge"
                                style={{
                                  borderColor: isSrcMismatch ? 'var(--case-warn)' : 'var(--case-ok)',
                                  color: isSrcMismatch ? 'var(--case-warn)' : 'var(--case-ok)',
                                }}
                                className="px-1.5 py-0.5 text-[9.5px] font-mono border rounded-[2px]"
                              >
                                {isSrcMismatch
                                  ? `SRC ACTIVO (HW ${(hwRate / 1000).toFixed(hwRate === 44100 ? 1 : 0)} kHz)`
                                  : `NATIVA EN DISPOSITIVO (${(hwRate / 1000).toFixed(hwRate === 44100 ? 1 : 0)} kHz)`}
                              </span>
                            )}
                          </div>
                          <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
                            {activeInfo.description}
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid="convert-session-sample-rate-btn"
                          disabled={isTransportBusy || isRateConverting}
                          onClick={async () => {
                            setIsRateConverting(true);
                            try {
                              const res = await onChangeSessionSampleRate(targetRate, {
                                createBackupCassette: backupBeforeRateChange,
                              });
                              await refreshLists();
                              if (res.ok) {
                                setStatusMsg(
                                  `Sesión convertida a ${targetInfo.title} (${recordedCount > 0 ? 'audio remuestreado offline sin alterar duración ni afinación' : 'motor reconfigurado'}).${res.backupCassetteId ? ` Respaldo guardado en biblioteca.` : ''}`
                                );
                              } else {
                                setStatusMsg(res.error ?? 'No se pudo convertir la frecuencia.');
                              }
                            } finally {
                              setIsRateConverting(false);
                            }
                          }}
                          className="case-drawn-btn px-3 py-1.5 text-xs font-mono font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {isRateConverting
                            ? 'Convirtiendo...'
                            : `Convertir sesión a ${targetInfo.shortLabel}`}
                        </button>
                      </div>

                      {isSrcMismatch && (
                        <div
                          data-testid="session-rate-mismatch-alert"
                          style={{
                            borderColor: 'var(--case-warn)',
                            backgroundColor: 'rgba(245, 158, 11, 0.08)',
                          }}
                          className="p-2 border rounded-[3px] text-[11px] flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            {audioBackendStatus?.sampleRateMismatchWarning ??
                              `El dispositivo opera a ${hwRate} Hz y la sesión está en ${activeRate} Hz (SRC activo, no nativa).`}
                          </span>
                          {canMatchHw && (
                            <button
                              type="button"
                              disabled={isTransportBusy || isRateConverting}
                              onClick={async () => {
                                setIsRateConverting(true);
                                try {
                                  const res = await onChangeSessionSampleRate(hwRate as SessionSampleRate, {
                                    createBackupCassette: backupBeforeRateChange,
                                  });
                                  await refreshLists();
                                  if (res.ok) {
                                    setStatusMsg(
                                      `Sesión alineada a ${getSessionSampleRateInfo(hwRate as SessionSampleRate).title} para operación 100% nativa.`
                                    );
                                  } else {
                                    setStatusMsg(res.error ?? 'No se pudo alinear la frecuencia.');
                                  }
                                } finally {
                                  setIsRateConverting(false);
                                }
                              }}
                              className="case-drawn-btn px-2 py-1 text-[10.5px] font-mono font-bold cursor-pointer disabled:opacity-50"
                            >
                              Convertir sesión a {hwRate === 44100 ? '44.1 kHz' : '48 kHz'} (Nativa)
                            </button>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            data-testid="backup-cassette-on-rate-change-checkbox"
                            checked={backupBeforeRateChange}
                            onChange={(e) => setBackupBeforeRateChange(e.target.checked)}
                          />
                          <span>Guardar respaldo del cassette original antes de convertir</span>
                        </label>
                        <span style={{ color: 'var(--case-ink-muted)' }}>
                          {isTransportBusy
                            ? 'Bloqueado: detené el transporte para convertir.'
                            : recordedCount > 0
                            ? 'Remuestrea pistas e insumos offline conservando duración/afinación.'
                            : 'Sin pistas grabadas: cambio directo de motor.'}
                        </span>
                      </div>
                    </>
                  );
                })()}
              </div>
            )}

            <div>
              <div className="text-xs font-display font-bold mb-2">
                Sesiones Guardadas ({sessions.length})
              </div>
              {sessions.length === 0 ? (
                <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs">
                  No hay sesiones guardadas todavía.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {sessions.map((s) => {
                    const sRateInfo = getSessionSampleRateInfo(resolveSessionSampleRate(s.sampleRate));
                    return (
                    <div
                      key={s.id}
                      className="case-panel p-2.5 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-semibold flex flex-wrap items-center gap-2">
                          <span>{s.productionMetadata.title}</span>
                          <span
                            style={{ borderColor: 'var(--case-border-muted)', color: 'var(--case-ink-muted)' }}
                            className="px-1.5 py-0.5 text-[9.5px] font-mono border rounded-[2px]"
                          >
                            {sRateInfo.badgeLabel}
                          </span>
                        </div>
                        <div
                          style={{ color: 'var(--case-ink-muted)' }}
                          className="text-[11px] font-mono tabular-nums"
                        >
                          {resolveMachineHardwareConfig(s.machineId).hardwareConfig.identity.shortName} · {sRateInfo.shortLabel} · Modo {s.recordingMode.toUpperCase()} · {sanitizeCaseAutomationState(s.automation).lanes.length} auto · {s.history.length} ops
                          {s.universalRouting
                            ? ` · Ruteo: ${s.universalRouting.buses.length} buses, ${s.universalRouting.returns.length} rtn, ${s.universalRouting.processorSlots.length} FX`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleLoadSession(s)}
                          className="case-drawn-btn-accent px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
                        >
                          Cargar
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteSessionFromDb(s.id);
                            await refreshLists();
                          }}
                          style={{ color: 'var(--case-danger)' }}
                          className="case-drawn-btn px-2 py-1 text-xs font-mono cursor-pointer"
                        >
                          Borrar
                        </button>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {statusMsg && (
          <p
            style={{ color: 'var(--case-accent)' }}
            className="case-panel mt-4 text-xs font-mono px-3 py-2"
          >
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
};
