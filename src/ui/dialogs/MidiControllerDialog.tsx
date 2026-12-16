import React, { useMemo, useRef, useState } from 'react';
import {
  CASE_FUTURE_CONTROLLER_PROFILE,
  type CaseMidiAssignableTargetDescriptor,
  type CaseMidiCalibrationConfig,
  type CaseMidiCalibrationCurve,
  type CaseMidiCcEncoding,
  type CaseMidiControllerStatus,
  type CaseMidiControlTarget,
  type CaseMidiDeviceProfile,
  type CaseMidiMappingEntry,
  type CaseMidiMessageType,
  type CaseMidiPersistedConfig,
  type CaseMidiTakeoverMode,
  DEFAULT_CLASSIC_DEVICE_PROFILE,
} from '../../midi/MidiControllerBridge';
import {
  parseMidiProfileOrConfigJson,
  serializeMidiConfigJson,
} from '../../midi/MidiPersistence';

interface MidiControllerDialogProps {
  open: boolean;
  machineName: string;
  midiStatus: CaseMidiControllerStatus;
  assignableTargets: readonly CaseMidiAssignableTargetDescriptor[];
  onClose: () => void;
  onConnectMidi: () => Promise<void> | void;
  onDisconnectMidi: () => void;
  onSelectInputPort: (portId: string | 'all' | null) => void;
  onSelectOutputPort: (portId: string | 'all' | null) => void;
  onToggleFeedback: (enabled: boolean) => void;
  onSyncFeedback: () => void;
  onSetDefaultTakeoverMode: (mode: CaseMidiTakeoverMode) => void;
  onSetAutoMatchProfiles: (enabled: boolean) => void;
  onSetBankSize: (size: number) => void;
  onActivateProfile: (profileId: string) => void;
  onSaveAsProfile: (name: string) => void;
  onDeleteProfile: (profileId: string) => void;
  onResetDefaultMappings: () => void;
  onExportPersistedConfig: () => CaseMidiPersistedConfig;
  onImportPersistedConfig: (config: CaseMidiPersistedConfig) => void;
  onImportProfile?: (profile: CaseMidiDeviceProfile) => void;
  onMidiLearn: (target: CaseMidiControlTarget | null) => void;
  onUpsertMapping: (entry: CaseMidiMappingEntry) => void;
  onUpdateMappingCalibration: (mappingId: string, patch: Partial<CaseMidiCalibrationConfig>) => void;
  onRemoveMapping: (mappingId: string) => void;
}

const CURVE_LABELS: Record<CaseMidiCalibrationCurve, string> = {
  linear: 'Lineal',
  logarithmic: 'Logarítmica',
  exponential: 'Exponencial',
  'center-detent': 'Detent Central',
};

const ENCODING_LABELS: Record<CaseMidiCcEncoding, string> = {
  absolute: 'Absoluto',
  'relative-twos-comp': 'Encoder Rel. (2s Comp)',
  'relative-binary-offset': 'Encoder Rel. (Bin. Offset 64)',
  'relative-sign-bit': 'Encoder Rel. (Sign Bit)',
};

function describeMidiSource(m: CaseMidiMappingEntry): string {
  const chStr = typeof m.channel === 'number' ? `Ch ${m.channel + 1}` : 'Todos Ch';
  const type = m.messageType ?? 'cc';
  if (type === 'pitch-bend') {
    return `Pitch Bend 14-bit · ${chStr}`;
  }
  if (type === 'note') {
    return `Note ${m.note ?? m.cc} · ${chStr}`;
  }
  if (typeof m.ccLsb === 'number') {
    return `CC ${m.cc}+${m.ccLsb} (14-bit) · ${chStr}`;
  }
  if (m.ccEncoding && m.ccEncoding !== 'absolute') {
    return `CC ${m.cc} (${ENCODING_LABELS[m.ccEncoding]}) · ${chStr}`;
  }
  return `CC ${m.cc} (7-bit) · ${chStr}`;
}

export const MidiControllerDialog: React.FC<MidiControllerDialogProps> = ({
  open,
  machineName,
  midiStatus,
  assignableTargets,
  onClose,
  onConnectMidi,
  onDisconnectMidi,
  onSelectInputPort,
  onSelectOutputPort,
  onToggleFeedback,
  onSyncFeedback,
  onSetDefaultTakeoverMode,
  onSetAutoMatchProfiles,
  onSetBankSize,
  onActivateProfile,
  onSaveAsProfile,
  onDeleteProfile,
  onResetDefaultMappings,
  onExportPersistedConfig,
  onImportPersistedConfig,
  onImportProfile,
  onMidiLearn,
  onUpsertMapping,
  onUpdateMappingCalibration,
  onRemoveMapping,
}) => {
  const [selectedGroup, setSelectedGroup] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingMappingId, setEditingMappingId] = useState<string | null>(null);
  const [newProfileName, setNewProfileName] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [manualDraft, setManualDraft] = useState<{
    target: CaseMidiControlTarget;
    label: string;
    messageType: CaseMidiMessageType;
    cc: number;
    ccLsb: string;
    note: number;
    channel: string;
    ccEncoding: CaseMidiCcEncoding;
    mode: CaseMidiMappingEntry['mode'];
    curve: CaseMidiCalibrationCurve;
    takeoverMode: 'inherit' | CaseMidiTakeoverMode;
    invert: boolean;
    inputMinPct: number;
    inputMaxPct: number;
    minOutPct: number;
    maxOutPct: number;
    centerDeadzonePct: number;
    relativeStepScale: number;
    feedbackEnabled: boolean;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const targetMetaByKey = useMemo(() => {
    const map = new Map<string, CaseMidiAssignableTargetDescriptor>();
    for (const t of assignableTargets) {
      map.set(t.target, t);
    }
    return map;
  }, [assignableTargets]);

  const groups = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of assignableTargets) {
      if (!seen.has(t.group)) {
        seen.set(t.group, t.groupLabel);
      }
    }
    return Array.from(seen.entries());
  }, [assignableTargets]);

  const filteredTargets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assignableTargets.filter((t) => {
      if (selectedGroup !== 'all' && t.group !== selectedGroup) return false;
      if (!q) return true;
      return (
        t.label.toLowerCase().includes(q) ||
        t.target.toLowerCase().includes(q) ||
        t.groupLabel.toLowerCase().includes(q)
      );
    });
  }, [assignableTargets, searchQuery, selectedGroup]);

  const mappingByTarget = useMemo(() => {
    const map = new Map<string, CaseMidiMappingEntry>();
    for (const m of midiStatus.mappings) {
      map.set(m.target, m);
    }
    return map;
  }, [midiStatus.mappings]);

  if (!open) return null;

  const isCustomProfile =
    midiStatus.activeProfileId !== DEFAULT_CLASSIC_DEVICE_PROFILE.id &&
    midiStatus.activeProfileId !== CASE_FUTURE_CONTROLLER_PROFILE.id;

  const openManualEditor = (
    desc: CaseMidiAssignableTargetDescriptor,
    existing?: CaseMidiMappingEntry
  ) => {
    const defaultMode: CaseMidiMappingEntry['mode'] =
      existing?.mode ??
      (desc.valueType === 'trigger'
        ? 'trigger-on-high'
        : desc.valueType === 'toggle'
        ? 'toggle-on-high'
        : 'continuous');
    const cal = existing?.calibration;
    setManualDraft({
      target: desc.target,
      label: existing?.label ?? desc.label,
      messageType: existing?.messageType ?? 'cc',
      cc: existing?.cc ?? 16,
      ccLsb: typeof existing?.ccLsb === 'number' ? String(existing.ccLsb) : '',
      note: existing?.note ?? existing?.cc ?? 60,
      channel: typeof existing?.channel === 'number' ? String(existing.channel) : 'all',
      ccEncoding: existing?.ccEncoding ?? 'absolute',
      mode: defaultMode,
      curve: cal?.curve ?? 'linear',
      takeoverMode: cal?.takeoverMode ?? 'inherit',
      invert: Boolean(cal?.invert),
      inputMinPct: Math.round((cal?.inputMin ?? 0) * 100),
      inputMaxPct: Math.round((cal?.inputMax ?? 1) * 100),
      minOutPct: Math.round((cal?.minNormalized ?? 0) * 100),
      maxOutPct: Math.round((cal?.maxNormalized ?? 1) * 100),
      centerDeadzonePct: Math.round((cal?.centerDeadzone ?? 0) * 100),
      relativeStepScale: cal?.relativeStepScale ?? 1 / 64,
      feedbackEnabled: existing?.feedbackEnabled !== false,
    });
  };

  const handleSaveManualDraft = () => {
    if (!manualDraft) return;
    const parsedLsb =
      manualDraft.messageType === 'cc' &&
      manualDraft.ccEncoding === 'absolute' &&
      manualDraft.ccLsb.trim() !== ''
        ? Math.max(0, Math.min(127, Math.round(Number(manualDraft.ccLsb))))
        : undefined;
    const parsedCh =
      manualDraft.channel === 'all'
        ? undefined
        : Math.max(0, Math.min(15, Math.round(Number(manualDraft.channel))));
    const inMin = Math.max(0, Math.min(0.95, manualDraft.inputMinPct / 100));
    const inMax = Math.max(inMin + 0.05, Math.min(1, manualDraft.inputMaxPct / 100));
    const outMin = Math.max(0, Math.min(1, manualDraft.minOutPct / 100));
    const outMax = Math.max(outMin, Math.min(1, manualDraft.maxOutPct / 100));

    const entry: CaseMidiMappingEntry = {
      id: mappingByTarget.get(manualDraft.target)?.id ?? `midi-custom-${manualDraft.target}`,
      cc: manualDraft.messageType === 'note' ? manualDraft.note : manualDraft.cc,
      ...(typeof parsedLsb === 'number' && Number.isFinite(parsedLsb) ? { ccLsb: parsedLsb } : {}),
      ...(manualDraft.messageType === 'note' ? { note: manualDraft.note } : {}),
      messageType: manualDraft.messageType,
      ...(manualDraft.messageType === 'cc' ? { ccEncoding: manualDraft.ccEncoding } : {}),
      ...(typeof parsedCh === 'number' && Number.isFinite(parsedCh) ? { channel: parsedCh } : {}),
      target: manualDraft.target,
      label: manualDraft.label.trim() || manualDraft.target,
      mode: manualDraft.mode,
      feedbackEnabled: manualDraft.feedbackEnabled,
      calibration: {
        curve: manualDraft.curve,
        ...(manualDraft.takeoverMode !== 'inherit'
          ? { takeoverMode: manualDraft.takeoverMode }
          : {}),
        invert: manualDraft.invert,
        inputMin: inMin,
        inputMax: inMax,
        minNormalized: outMin,
        maxNormalized: outMax,
        centerDeadzone: Math.max(0, Math.min(0.25, manualDraft.centerDeadzonePct / 100)),
        resolution:
          manualDraft.messageType === 'pitch-bend' || typeof parsedLsb === 'number'
            ? '14bit'
            : '7bit',
        relativeStepScale: Math.max(0.001, Math.min(0.25, manualDraft.relativeStepScale)),
      },
    };
    onUpsertMapping(entry);
    setStatusMessage(`Asignación guardada: ${entry.label} (${describeMidiSource(entry)})`);
    setManualDraft(null);
  };

  const handleExportJson = () => {
    const cfg = onExportPersistedConfig();
    const json = serializeMidiConfigJson(cfg);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `case-midi-${midiStatus.activeProfileId}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage('Configuración y perfil MIDI exportados en JSON.');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseMidiProfileOrConfigJson(text);
    if (!parsed) {
      setStatusMessage('El archivo JSON no tiene un formato válido de perfil o configuración MIDI C.A.S.E.');
    } else if (parsed.kind === 'profile') {
      onImportProfile?.(parsed.profile);
      setStatusMessage(
        `Perfil "${parsed.profile.name}" importado sin sobrescribir puertos ni perfiles locales.`
      );
    } else {
      onImportPersistedConfig(parsed.config);
      setStatusMessage(
        'Configuración MIDI importada (perfiles locales y puertos existentes conservados).'
      );
    }
    e.target.value = '';
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Infraestructura MIDI y Controladores"
      data-testid="midi-config-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 overflow-y-auto"
    >
      <div
        style={{
          backgroundColor: 'var(--case-panel)',
          borderColor: 'var(--case-border)',
          color: 'var(--case-ink)',
        }}
        className="w-full max-w-5xl max-h-[92vh] overflow-y-auto border-2 p-4 shadow-2xl flex flex-col gap-3"
      >
        {/* Header */}
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5"
        >
          <div>
            <h2 className="font-display font-bold text-base tracking-tight">
              Infraestructura MIDI · Controladores Externos ({machineName})
            </h2>
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
              Bridge MIDI independiente · Parámetros reales expuestos por el modelo activo · Persistencia automática sin hardware requerido
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="case-drawn-btn px-3 py-1 text-xs font-mono cursor-pointer"
          >
            Cerrar
          </button>
        </div>

        {/* Status banner */}
        <div className="case-panel-soft p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2 font-mono">
            <span
              style={{
                backgroundColor: midiStatus.active ? 'var(--case-ok)' : 'var(--case-accent-2)',
                color: midiStatus.active ? 'var(--case-ok-ink)' : 'var(--case-accent-2-ink)',
              }}
              className="px-2 py-0.5 text-[10px] font-bold"
            >
              {midiStatus.active
                ? 'MIDI ACTIVO'
                : midiStatus.supported
                ? 'SIN HARDWARE CONECTADO (MODO PREPARACIÓN)'
                : 'WEB MIDI NO SOPORTADO EN NAVEGADOR'}
            </span>
            <span>
              Entradas: {midiStatus.inputs.filter((i) => i.state === 'connected').length} · Salidas:{' '}
              {midiStatus.outputs.filter((o) => o.state === 'connected').length}
            </span>
            {midiStatus.lastEventLabel && (
              <span style={{ color: 'var(--case-accent)' }}>
                Último: {midiStatus.lastEventLabel}
              </span>
            )}
            {midiStatus.pickupWaitingMappingIds.length > 0 && (
              <span style={{ color: 'var(--case-accent-2)' }}>
                Pickup esperando cruce: {midiStatus.pickupWaitingMappingIds.length} control(es)
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!midiStatus.active ? (
              <button
                type="button"
                data-testid="midi-dialog-connect-btn"
                onClick={() => void onConnectMidi()}
                className="case-drawn-btn-accent px-2.5 py-1 text-[11px] font-mono font-bold cursor-pointer"
              >
                Conectar Web MIDI
              </button>
            ) : (
              <button
                type="button"
                data-testid="midi-dialog-disconnect-btn"
                onClick={onDisconnectMidi}
                className="case-drawn-btn px-2.5 py-1 text-[11px] font-mono cursor-pointer"
              >
                Desconectar
              </button>
            )}
            <button
              type="button"
              onClick={onSyncFeedback}
              disabled={!midiStatus.feedbackEnabled}
              className="case-drawn-btn px-2.5 py-1 text-[11px] font-mono cursor-pointer disabled:opacity-40"
            >
              Sincronizar Feedback
            </button>
          </div>
        </div>

        {/* Browser SysEx / MMC & Motorized Fader Compatibility Notice */}
        <div
          style={{ borderColor: 'var(--case-border-muted)', color: 'var(--case-ink-muted)' }}
          className="border px-2.5 py-1.5 text-[10.5px] font-mono flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            MMC SysEx: {midiStatus.sysexEnabled ? 'Habilitado' : 'Bloqueado (sysex: false en Web MIDI)'} · Usa CC 102–108 / Note para transporte universal sin SysEx.
          </span>
          <span>
            Faders motorizados: protección anti-bucle activa (retención 150 ms + detección Touch).
          </span>
        </div>

        {statusMessage && (
          <div
            style={{ borderColor: 'var(--case-accent)', color: 'var(--case-ink)' }}
            className="border px-2.5 py-1.5 text-[11px] font-mono flex items-center justify-between"
          >
            <span>{statusMessage}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="underline cursor-pointer"
            >
              OK
            </button>
          </div>
        )}

        {/* Ports + Behavior + Profiles Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
          {/* Ports */}
          <div className="case-panel-soft p-3 flex flex-col gap-2">
            <div className="font-display font-bold text-xs">Puertos MIDI (Entrada / Salida)</div>
            <label className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--case-ink-muted)' }}>Puerto de Entrada</span>
              <select
                data-testid="midi-input-port-select"
                value={midiStatus.selectedInputId ?? 'none'}
                onChange={(e) => {
                  const v = e.target.value;
                  onSelectInputPort(v === 'none' ? null : v);
                }}
                style={{
                  backgroundColor: 'var(--case-panel)',
                  borderColor: 'var(--case-border-muted)',
                  color: 'var(--case-ink)',
                }}
                className="border px-2 py-1 font-mono text-[11px]"
              >
                <option value="all">Todos los puertos conectados</option>
                <option value="none">Ninguno (Entrada desactivada)</option>
                {midiStatus.inputs.map((inp) => (
                  <option key={inp.id} value={inp.id}>
                    {inp.name} ({inp.manufacturer}) ·{' '}
                    {inp.state === 'connected' ? 'Conectado' : 'Desconectado'}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--case-ink-muted)' }}>Puerto de Salida (Feedback)</span>
              <select
                data-testid="midi-output-port-select"
                value={midiStatus.selectedOutputId ?? 'none'}
                onChange={(e) => {
                  const v = e.target.value;
                  onSelectOutputPort(v === 'none' ? null : v);
                }}
                style={{
                  backgroundColor: 'var(--case-panel)',
                  borderColor: 'var(--case-border-muted)',
                  color: 'var(--case-ink)',
                }}
                className="border px-2 py-1 font-mono text-[11px]"
              >
                <option value="all">Todos los puertos conectados</option>
                <option value="none">Desactivado (Sin salida)</option>
                {midiStatus.outputs.map((out) => (
                  <option key={out.id} value={out.id}>
                    {out.name} ({out.manufacturer}) ·{' '}
                    {out.state === 'connected' ? 'Conectado' : 'Desconectado'}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 text-[11px] cursor-pointer mt-1">
              <input
                type="checkbox"
                checked={midiStatus.feedbackEnabled}
                onChange={(e) => onToggleFeedback(e.target.checked)}
              />
              <span>Enviar Feedback MIDI (LEDs y faders motorizados)</span>
            </label>
          </div>

          {/* Behavior */}
          <div className="case-panel-soft p-3 flex flex-col gap-2">
            <div className="font-display font-bold text-xs">Comportamiento de Controles</div>
            <div className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--case-ink-muted)' }}>
                Modo Takeover Global (Faders / Potenciómetros)
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="midi-takeover-immediate-btn"
                  onClick={() => onSetDefaultTakeoverMode('immediate')}
                  style={
                    midiStatus.defaultTakeoverMode === 'immediate'
                      ? {
                          backgroundColor: 'var(--case-accent)',
                          color: 'var(--case-accent-ink)',
                        }
                      : undefined
                  }
                  className="case-drawn-btn px-2 py-1 text-[10.5px] font-mono cursor-pointer"
                >
                  Actualización Inmediata
                </button>
                <button
                  type="button"
                  data-testid="midi-takeover-pickup-btn"
                  onClick={() => onSetDefaultTakeoverMode('pickup')}
                  style={
                    midiStatus.defaultTakeoverMode === 'pickup'
                      ? {
                          backgroundColor: 'var(--case-accent)',
                          color: 'var(--case-accent-ink)',
                        }
                      : undefined
                  }
                  className="case-drawn-btn px-2 py-1 text-[10.5px] font-mono cursor-pointer"
                >
                  Pickup (Sin Saltos)
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] mt-1">
              <span style={{ color: 'var(--case-ink-muted)' }}>Tamaño de Banco (bank-ch)</span>
              <input
                type="number"
                min={1}
                max={16}
                value={midiStatus.bankSize}
                onChange={(e) => onSetBankSize(Number(e.target.value) || 4)}
                style={{
                  backgroundColor: 'var(--case-panel)',
                  borderColor: 'var(--case-border-muted)',
                  color: 'var(--case-ink)',
                }}
                className="w-16 border px-2 py-0.5 font-mono text-[11px]"
              />
            </div>

            <label className="flex items-center gap-2 text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={midiStatus.autoMatchProfiles}
                onChange={(e) => onSetAutoMatchProfiles(e.target.checked)}
              />
              <span>Autodetectar perfil al conectar hardware</span>
            </label>
          </div>

          {/* Profiles */}
          <div className="case-panel-soft p-3 flex flex-col gap-2">
            <div className="font-display font-bold text-xs">Perfiles de Controladores</div>
            <select
              data-testid="midi-profile-select"
              value={midiStatus.activeProfileId}
              onChange={(e) => onActivateProfile(e.target.value)}
              style={{
                backgroundColor: 'var(--case-panel)',
                borderColor: 'var(--case-border-muted)',
                color: 'var(--case-ink)',
              }}
              className="border px-2 py-1 font-mono text-[11px]"
            >
              {midiStatus.profiles.map((p: CaseMidiDeviceProfile) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <div className="flex gap-1.5">
              <input
                type="text"
                placeholder="Nombre nuevo perfil..."
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value)}
                style={{
                  backgroundColor: 'var(--case-panel)',
                  borderColor: 'var(--case-border-muted)',
                  color: 'var(--case-ink)',
                }}
                className="flex-1 min-w-0 border px-2 py-1 font-mono text-[11px]"
              />
              <button
                type="button"
                data-testid="midi-save-profile-btn"
                onClick={() => {
                  onSaveAsProfile(newProfileName || `Perfil ${machineName}`);
                  setNewProfileName('');
                  setStatusMessage('Perfil guardado en almacenamiento local.');
                }}
                className="case-drawn-btn px-2 py-1 text-[10.5px] font-mono cursor-pointer"
              >
                Guardar
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={onResetDefaultMappings}
                className="case-drawn-btn px-2 py-0.5 text-[10.5px] font-mono cursor-pointer"
              >
                Mapa CC estándar
              </button>
              {isCustomProfile && (
                <button
                  type="button"
                  onClick={() => onDeleteProfile(midiStatus.activeProfileId)}
                  className="case-drawn-btn px-2 py-0.5 text-[10.5px] font-mono cursor-pointer"
                >
                  Eliminar perfil
                </button>
              )}
              <button
                type="button"
                onClick={handleExportJson}
                className="case-drawn-btn px-2 py-0.5 text-[10.5px] font-mono cursor-pointer"
              >
                Exportar JSON
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="case-drawn-btn px-2 py-0.5 text-[10.5px] font-mono cursor-pointer"
              >
                Importar JSON
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={(e) => void handleImportFile(e)}
                className="hidden"
              />
            </div>
          </div>
        </div>

        {/* Manual Mapping & Calibration Editor Modal Section */}
        {manualDraft && (
          <div
            data-testid="midi-manual-editor"
            style={{ borderColor: 'var(--case-accent)' }}
            className="case-panel-soft border-2 p-3 flex flex-col gap-2 text-[11px]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="font-display font-bold text-xs">
                Configurar Asignación y Calibración: {manualDraft.label} ({manualDraft.target})
              </div>
              <button
                type="button"
                onClick={() => setManualDraft(null)}
                className="case-drawn-btn px-2 py-0.5 font-mono cursor-pointer"
              >
                Cancelar
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="flex flex-col gap-0.5">
                <span>Tipo de Mensaje</span>
                <select
                  value={manualDraft.messageType}
                  onChange={(e) =>
                    setManualDraft({
                      ...manualDraft,
                      messageType: e.target.value as CaseMidiMessageType,
                    })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                >
                  <option value="cc">Control Change (CC)</option>
                  <option value="note">Note On / Off</option>
                  <option value="pitch-bend">Pitch Bend (14-bit)</option>
                </select>
              </label>

              {manualDraft.messageType === 'cc' && (
                <>
                  <label className="flex flex-col gap-0.5">
                    <span>CC (0–127)</span>
                    <input
                      type="number"
                      min={0}
                      max={127}
                      value={manualDraft.cc}
                      onChange={(e) =>
                        setManualDraft({
                          ...manualDraft,
                          cc: Math.max(0, Math.min(127, Number(e.target.value) || 0)),
                        })
                      }
                      className="border px-1.5 py-1 font-mono bg-black/20"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span>Codificación CC</span>
                    <select
                      value={manualDraft.ccEncoding}
                      onChange={(e) =>
                        setManualDraft({
                          ...manualDraft,
                          ccEncoding: e.target.value as CaseMidiCcEncoding,
                        })
                      }
                      className="border px-1.5 py-1 font-mono bg-black/20"
                    >
                      <option value="absolute">Absoluto</option>
                      <option value="relative-twos-comp">Encoder Relativo (2s Comp)</option>
                      <option value="relative-binary-offset">Encoder Relativo (Offset 64)</option>
                      <option value="relative-sign-bit">Encoder Relativo (Sign Bit)</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span>CC LSB 14-bit (opc.)</span>
                    <input
                      type="number"
                      min={0}
                      max={127}
                      placeholder="Ej. CC+32"
                      value={manualDraft.ccLsb}
                      onChange={(e) =>
                        setManualDraft({ ...manualDraft, ccLsb: e.target.value })
                      }
                      className="border px-1.5 py-1 font-mono bg-black/20"
                    />
                  </label>
                </>
              )}

              {manualDraft.messageType === 'note' && (
                <label className="flex flex-col gap-0.5">
                  <span>Nota MIDI (0–127)</span>
                  <input
                    type="number"
                    min={0}
                    max={127}
                    value={manualDraft.note}
                    onChange={(e) =>
                      setManualDraft({
                        ...manualDraft,
                        note: Math.max(0, Math.min(127, Number(e.target.value) || 0)),
                      })
                    }
                    className="border px-1.5 py-1 font-mono bg-black/20"
                  />
                </label>
              )}

              <label className="flex flex-col gap-0.5">
                <span>Canal MIDI</span>
                <select
                  value={manualDraft.channel}
                  onChange={(e) =>
                    setManualDraft({ ...manualDraft, channel: e.target.value })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                >
                  <option value="all">Cualquiera (Omni)</option>
                  {Array.from({ length: 16 }, (_, i) => (
                    <option key={i} value={String(i)}>
                      Canal {i + 1}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-0.5">
                <span>Modo de Control</span>
                <select
                  value={manualDraft.mode}
                  onChange={(e) =>
                    setManualDraft({
                      ...manualDraft,
                      mode: e.target.value as CaseMidiMappingEntry['mode'],
                    })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                >
                  <option value="continuous">Continuo</option>
                  <option value="toggle-on-high">Toggle (al pulsar)</option>
                  <option value="trigger-on-high">Trigger (disparo)</option>
                  <option value="momentary">Momentáneo (mantener)</option>
                </select>
              </label>

              <label className="flex flex-col gap-0.5">
                <span>Curva de Respuesta</span>
                <select
                  value={manualDraft.curve}
                  onChange={(e) =>
                    setManualDraft({
                      ...manualDraft,
                      curve: e.target.value as CaseMidiCalibrationCurve,
                    })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                >
                  {Object.entries(CURVE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-0.5">
                <span>Takeover</span>
                <select
                  value={manualDraft.takeoverMode}
                  onChange={(e) =>
                    setManualDraft({
                      ...manualDraft,
                      takeoverMode: e.target.value as 'inherit' | CaseMidiTakeoverMode,
                    })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                >
                  <option value="inherit">Heredar global ({midiStatus.defaultTakeoverMode})</option>
                  <option value="immediate">Inmediato</option>
                  <option value="pickup">Pickup (sin saltos)</option>
                </select>
              </label>

              <label className="flex flex-col gap-0.5">
                <span>Recorrido Entrada Mín (%)</span>
                <input
                  type="number"
                  min={0}
                  max={95}
                  value={manualDraft.inputMinPct}
                  onChange={(e) =>
                    setManualDraft({ ...manualDraft, inputMinPct: Number(e.target.value) || 0 })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                />
              </label>

              <label className="flex flex-col gap-0.5">
                <span>Recorrido Entrada Máx (%)</span>
                <input
                  type="number"
                  min={5}
                  max={100}
                  value={manualDraft.inputMaxPct}
                  onChange={(e) =>
                    setManualDraft({ ...manualDraft, inputMaxPct: Number(e.target.value) || 100 })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                />
              </label>

              <label className="flex flex-col gap-0.5">
                <span>Salida Mín (%)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={manualDraft.minOutPct}
                  onChange={(e) =>
                    setManualDraft({ ...manualDraft, minOutPct: Number(e.target.value) || 0 })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                />
              </label>

              <label className="flex flex-col gap-0.5">
                <span>Salida Máx (%)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={manualDraft.maxOutPct}
                  onChange={(e) =>
                    setManualDraft({ ...manualDraft, maxOutPct: Number(e.target.value) || 100 })
                  }
                  className="border px-1.5 py-1 font-mono bg-black/20"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manualDraft.invert}
                    onChange={(e) =>
                      setManualDraft({ ...manualDraft, invert: e.target.checked })
                    }
                  />
                  <span>Invertir polaridad</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manualDraft.feedbackEnabled}
                    onChange={(e) =>
                      setManualDraft({ ...manualDraft, feedbackEnabled: e.target.checked })
                    }
                  />
                  <span>Feedback MIDI</span>
                </label>
              </div>
              <button
                type="button"
                data-testid="midi-manual-save-btn"
                onClick={handleSaveManualDraft}
                className="case-drawn-btn-accent px-3 py-1 font-mono font-bold cursor-pointer"
              >
                Guardar Asignación
              </button>
            </div>
          </div>
        )}

        {/* Two-column workspace: Model-strict Parameters & Active Mappings */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* Left: Model-strict Parameter Catalog */}
          <div className="case-panel-soft p-3 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-display font-bold text-xs">
                Parámetros del Modelo Activo ({filteredTargets.length})
              </div>
              <select
                data-testid="midi-target-group-filter"
                value={selectedGroup}
                onChange={(e) => setSelectedGroup(e.target.value)}
                style={{
                  backgroundColor: 'var(--case-panel)',
                  borderColor: 'var(--case-border-muted)',
                  color: 'var(--case-ink)',
                }}
                className="border px-2 py-0.5 font-mono text-[10.5px]"
              >
                <option value="all">Todos los grupos</option>
                {groups.map(([gKey, gLabel]) => (
                  <option key={gKey} value={gKey}>
                    {gLabel}
                  </option>
                ))}
              </select>
            </div>

            <input
              type="text"
              placeholder="Buscar parámetro (fader, pan, monmix, echo, play...)"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{
                backgroundColor: 'var(--case-panel)',
                borderColor: 'var(--case-border-muted)',
                color: 'var(--case-ink)',
              }}
              className="border px-2 py-1 font-mono text-[11px]"
            />

            <div className="max-h-72 overflow-y-auto flex flex-col gap-1 pr-1" data-testid="midi-model-targets-list">
              {filteredTargets.map((desc) => {
                const existing = mappingByTarget.get(desc.target);
                const learning = midiStatus.learnTarget === desc.target;
                return (
                  <div
                    key={desc.target}
                    style={{ borderColor: 'var(--case-border-muted)' }}
                    className="border p-1.5 flex items-center justify-between gap-2 text-[10.5px]"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold truncate">{desc.label}</div>
                      <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[9.5px] truncate">
                        {desc.target} · {existing ? describeMidiSource(existing) : 'Sin asignar'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onMidiLearn(learning ? null : desc.target)}
                        style={
                          learning
                            ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                            : undefined
                        }
                        className="case-drawn-btn px-1.5 py-0.5 font-mono cursor-pointer"
                      >
                        {learning ? 'Esperando...' : 'Learn'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openManualEditor(desc, existing)}
                        className="case-drawn-btn px-1.5 py-0.5 font-mono cursor-pointer"
                      >
                        {existing ? 'Editar' : 'Asignar'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Active Mappings & Quick Calibration */}
          <div className="case-panel-soft p-3 flex flex-col gap-2">
            <div className="font-display font-bold text-xs">
              Asignaciones Activas ({midiStatus.mappings.length})
            </div>
            <div className="max-h-80 overflow-y-auto flex flex-col gap-1.5 pr-1" data-testid="midi-active-mappings-list">
              {midiStatus.mappings.map((m) => {
                const isExpanded = editingMappingId === m.id;
                const isWaitingPickup = midiStatus.pickupWaitingMappingIds.includes(m.id);
                const desc = targetMetaByKey.get(m.target);
                return (
                  <div
                    key={m.id}
                    style={{ borderColor: 'var(--case-border-muted)' }}
                    className="border p-2 flex flex-col gap-1.5 text-[10.5px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold truncate">
                          {m.label}
                          {isWaitingPickup && (
                            <span style={{ color: 'var(--case-accent-2)' }} className="ml-1.5 font-mono text-[9.5px]">
                              [PICKUP]
                            </span>
                          )}
                        </div>
                        <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[9.5px] truncate">
                          {describeMidiSource(m)} → {m.target} · Curva: {CURVE_LABELS[m.calibration?.curve ?? 'linear']}
                          {m.calibration?.invert ? ' · Inv' : ''}
                          {m.calibration?.takeoverMode ? ` · ${m.calibration.takeoverMode}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {desc && (
                          <button
                            type="button"
                            onClick={() => openManualEditor(desc, m)}
                            className="case-drawn-btn px-1.5 py-0.5 font-mono cursor-pointer"
                          >
                            Config
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setEditingMappingId(isExpanded ? null : m.id)}
                          className="case-drawn-btn px-1.5 py-0.5 font-mono cursor-pointer"
                        >
                          {isExpanded ? '−' : 'Curva'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveMapping(m.id)}
                          className="case-drawn-btn px-1.5 py-0.5 font-mono cursor-pointer"
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-white/10 font-mono text-[10px]">
                        <select
                          value={m.calibration?.curve ?? 'linear'}
                          onChange={(e) =>
                            onUpdateMappingCalibration(m.id, {
                              curve: e.target.value as CaseMidiCalibrationCurve,
                            })
                          }
                          className="border px-1 py-0.5 bg-black/20"
                        >
                          {Object.entries(CURVE_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>
                              {lbl}
                            </option>
                          ))}
                        </select>
                        <select
                          value={m.calibration?.takeoverMode ?? 'inherit'}
                          onChange={(e) =>
                            onUpdateMappingCalibration(m.id, {
                              takeoverMode:
                                e.target.value === 'inherit'
                                  ? undefined
                                  : (e.target.value as CaseMidiTakeoverMode),
                            })
                          }
                          className="border px-1 py-0.5 bg-black/20"
                        >
                          <option value="inherit">Global ({midiStatus.defaultTakeoverMode})</option>
                          <option value="immediate">Inmediato</option>
                          <option value="pickup">Pickup</option>
                        </select>
                        <label className="flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(m.calibration?.invert)}
                            onChange={(e) =>
                              onUpdateMappingCalibration(m.id, { invert: e.target.checked })
                            }
                          />
                          <span>Invertir</span>
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
