import React from 'react';
import {
  getSessionSampleRateInfo,
  resolveSessionSampleRate,
  SESSION_SAMPLE_RATES,
  type SessionSampleRate,
} from '../../audio/AudioStandard';
import type {
  AudioDiagnosticCategory,
  ConnectionDiagnosticsSnapshot,
  DiagnosticSeverity,
  PhysicalInputCalibrationResult,
  StreamChannelProbeReport,
} from '../../engine/AudioEngine';
import {
  PERFORMANCE_PROFILE_LIST,
  PerformanceProfileId,
  resolvePerformanceProfile,
} from '../../engine/PerformanceProfile';
import type {
  CaseMidiAssignableTargetDescriptor,
  CaseMidiControllerStatus,
  CaseMidiControlTarget,
} from '../../midi/MidiControllerBridge';

interface ConnectionDiagnosticDialogProps {
  open: boolean;
  diagnostics: ConnectionDiagnosticsSnapshot;
  midiStatus?: CaseMidiControllerStatus;
  midiAssignableTargets?: readonly CaseMidiAssignableTargetDescriptor[];
  onClose: () => void;
  onRefresh: () => void;
  onConnectAudioDevice: () => Promise<void> | void;
  onSelectPerformanceProfile?: (profile: PerformanceProfileId) => void;
  onTogglePerformanceInstrumentation?: (enabled: boolean) => void;
  onResetPerformanceStats?: () => void;
  onChangeSessionSampleRate?: (rate: SessionSampleRate) => Promise<void> | void;
  isTransportBusy?: boolean;
  onConnectMidi?: () => Promise<void> | void;
  onDisconnectMidi?: () => void;
  onMidiLearn?: (target: CaseMidiControlTarget | null) => void;
  onResetMidiMappings?: () => void;
  onOpenMidiConfigurator?: () => void;
  onUpdateInputCustomLabel?: (
    deviceSignature: string,
    inputChannel: number,
    customLabel: string
  ) => void;
  onResetInputCustomLabels?: (deviceSignature: string) => void;
  onInspectStreamChannels?: (deviceId?: string) => StreamChannelProbeReport;
  onCalibratePhysicalInputs?: (
    captureForPhysical1: StreamChannelProbeReport,
    captureForPhysical2: StreamChannelProbeReport,
    deviceSignature?: string
  ) => PhysicalInputCalibrationResult;
  onToggleStereoChannelSwap?: (deviceSignature?: string) => void;
  onResetPhysicalChannelMapping?: (deviceSignature?: string) => void;
  onMeasureLoopbackLatency?: (deviceId?: string) => Promise<{
    ok: boolean;
    deviceId: string;
    measuredRoundTripMs?: number;
    residualIoOffsetMs?: number;
    confidence?: number;
    error?: string;
  }>;
  onSetLatencyManualTrim?: (deviceId: string, manualTrimMs: number, deviceLabel?: string) => void;
  onResetLatencyCalibration?: (deviceId?: string) => void;
}

const CATEGORY_LABELS: Record<AudioDiagnosticCategory, string> = {
  none: 'Flujo verificado',
  'no-device': 'Dispositivo no detectado',
  'permission-denied': 'Permiso denegado / bloqueado',
  'input-silent': 'Entrada sin señal / pendiente',
  'device-busy': 'Entrada ocupada (uso exclusivo)',
  'device-disconnected': 'Dispositivo desconectado',
  'audio-engine-error': 'Error de motor de audio',
};

const SOURCE_LABELS: Record<'mic' | 'mic-line' | 'line' | 'line-b' | 'tape' | 'off', string> = {
  mic: 'MIC',
  'mic-line': 'MIC/LINE',
  line: 'LINE',
  'line-b': 'LINE B',
  tape: 'CINTA',
  off: 'OFF',
};

const MON_SOURCE_LABELS: Record<'channel' | 'input', string> = {
  channel: 'CH',
  input: 'IN',
};

function getStatusBadgeProps(severity: DiagnosticSeverity): {
  label: string;
  bg: string;
  ink: string;
  border: string;
} {
  if (severity === 'green') {
    return {
      label: '● VERDE · VERIFICADO',
      bg: 'var(--case-ok)',
      ink: 'var(--case-ok-ink)',
      border: 'var(--case-ok)',
    };
  }
  if (severity === 'red') {
    return {
      label: '✖ ROJO · ERROR',
      bg: 'var(--case-danger)',
      ink: 'var(--case-danger-ink)',
      border: 'var(--case-danger)',
    };
  }
  return {
    label: '▲ AMARILLO · PENDIENTE',
    bg: 'var(--case-accent-2)',
    ink: 'var(--case-accent-2-ink)',
    border: 'var(--case-accent-2)',
  };
}

export const ConnectionDiagnosticDialog: React.FC<ConnectionDiagnosticDialogProps> = ({
  open,
  diagnostics,
  midiStatus,
  midiAssignableTargets,
  onClose,
  onRefresh,
  onConnectAudioDevice,
  onSelectPerformanceProfile,
  onTogglePerformanceInstrumentation,
  onResetPerformanceStats,
  onChangeSessionSampleRate,
  isTransportBusy = false,
  onConnectMidi,
  onDisconnectMidi,
  onMidiLearn,
  onResetMidiMappings,
  onOpenMidiConfigurator,
  onUpdateInputCustomLabel,
  onResetInputCustomLabels,
  onInspectStreamChannels,
  onCalibratePhysicalInputs,
  onToggleStereoChannelSwap,
  onResetPhysicalChannelMapping,
  onMeasureLoopbackLatency,
  onSetLatencyManualTrim,
  onResetLatencyCalibration,
}) => {
  const [liveProbe, setLiveProbe] = React.useState<StreamChannelProbeReport | null>(null);
  const [probeCapture1, setProbeCapture1] = React.useState<StreamChannelProbeReport | null>(null);
  const [probeCapture2, setProbeCapture2] = React.useState<StreamChannelProbeReport | null>(null);
  const [calibrationResult, setCalibrationResult] =
    React.useState<PhysicalInputCalibrationResult | null>(null);
  const [loopbackMeasuring, setLoopbackMeasuring] = React.useState(false);
  const [loopbackStatus, setLoopbackStatus] = React.useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [latencyReportCopied, setLatencyReportCopied] = React.useState(false);

  if (!open) return null;

  const primaryPhysicalDev =
    diagnostics.detectedInputs.find((d) => !d.isVirtual && d.deviceId !== 'default' && d.connected) ??
    diagnostics.detectedInputs.find((d) => !d.isVirtual && d.connected) ??
    diagnostics.detectedInputs.find((d) => !d.isVirtual && d.deviceId !== 'default') ??
    diagnostics.detectedInputs.find((d) => !d.isVirtual);

  const runLiveProbe = () => {
    if (!onInspectStreamChannels) return null;
    const report = onInspectStreamChannels(primaryPhysicalDev?.deviceId);
    setLiveProbe(report);
    return report;
  };

  const capturePhysicalStep = (step: 1 | 2) => {
    const report = runLiveProbe();
    if (!report) return;
    if (step === 1) {
      setProbeCapture1(report);
      if (probeCapture2 && onCalibratePhysicalInputs) {
        const res = onCalibratePhysicalInputs(report, probeCapture2, primaryPhysicalDev?.deviceSignature);
        setCalibrationResult(res);
      }
    } else {
      setProbeCapture2(report);
      if (probeCapture1 && onCalibratePhysicalInputs) {
        const res = onCalibratePhysicalInputs(probeCapture1, report, primaryPhysicalDev?.deviceSignature);
        setCalibrationResult(res);
      }
    }
  };

  const globalBadge = getStatusBadgeProps(diagnostics.overallStatus);
  const engineBadge = getStatusBadgeProps(diagnostics.audioEngine.status);
  const physicalInputs = diagnostics.detectedInputs.filter((d) => !d.isVirtual);
  const activeProfileSpec = resolvePerformanceProfile(diagnostics.audioEngine.performanceProfile);
  const perfEnabled = diagnostics.audioEngine.performanceInstrumentationEnabled;
  const perfStats = diagnostics.audioEngine.performanceStats;
  const sessionRateInfo = getSessionSampleRateInfo(
    resolveSessionSampleRate(diagnostics.audioEngine.projectSampleRate)
  );

  const physicalSteps: Array<{
    step: string;
    detail: string;
    note: string;
  }> = [
    {
      step: '1. Conectar PreSonus AudioBox GO por USB-C en Windows',
      detail: `Asegurate de cerrar DAWs, ASIO exclusivo o videollamadas. En Windows Sonido → Entrada y Salida: seleccioná PreSonus AudioBox GO (${sessionRateInfo.shortLabel} / 24-bit para ejecución nativa sin SRC).`,
      note: 'Verificación física en SO',
    },
    {
      step: '2. Autorizar y detectar la placa en C.A.S.E.',
      detail:
        'Pulsá "Conectar / Detectar Placa". La enumeración sola deja el canal en AMARILLO hasta recibir audio real.',
      note: 'Estado pasa a VERDE solo con pico > 0.002',
    },
    {
      step: '3. Probar Entrada 1 (Combo XLR/TRS Mic/Line) y Entrada 2 (1/4" TS Inst/Line)',
      detail:
        'Asigná CH 1 → PreSonus AudioBox GO · Entrada física 1 (MIC/LINE) y CH 2 → PreSonus AudioBox GO · Entrada física 2 (LINE). Tocá o hablá con el control GAIN de la AudioBox GO en ~50% y MIX al 100% Playback (o intermedio si querés cero latencia física).',
      note: 'Verificación física + medidor en vivo',
    },
    {
      step: '4. Validar monitoreo independiente y grabación (SYNC / 4 CH)',
      detail:
        'Activá MON + IN o CH en el canal para escuchar por software. Armá REC solo en el canal deseado y comprobá que los canales desarmados NO borran sus pistas.',
      note: 'Comprobación auditiva en auriculares / Main Out',
    },
    {
      step: '5. Verificar salidas Main Out L/R, Phones y aislamiento PHONES',
      detail:
        'Subí PHONES LEVEL con MASTER en 0: debés oír monitoreo en Phones sin actividad en Main Out L/R ni en el WAV exportado.',
      note: 'Requiere escucha física en salida Phones y monitores',
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="diag-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-4xl p-5 max-h-[92vh] overflow-y-auto"
      >
        {/* Header */}
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b"
        >
          <div>
            <h2 id="diag-title" className="text-base font-display font-bold">
              Configuración de Audio, Dispositivos y Latencia · {diagnostics.machineName}
            </h2>
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
              Regla de honestidad: solo VERDE con stream activo y flujo real comprobado; la enumeración sola queda en AMARILLO.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onConnectAudioDevice()}
              className="case-drawn-btn-accent px-2.5 py-1 text-xs font-display font-bold cursor-pointer"
            >
              Conectar / Detectar Placa
            </button>
            <button
              type="button"
              onClick={onRefresh}
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
            >
              Actualizar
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

        {/* Global Diagnostic Banner */}
        <div
          style={{
            backgroundColor: 'var(--case-panel-2)',
            borderColor: globalBadge.border,
          }}
          className="mt-3 p-3 rounded-[4px] border flex flex-col gap-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                style={{
                  backgroundColor: globalBadge.bg,
                  color: globalBadge.ink,
                }}
                className="px-2 py-0.5 text-[10px] font-mono font-bold rounded-[2px]"
              >
                {globalBadge.label}
              </span>
              <span className="text-xs font-display font-bold">
                {CATEGORY_LABELS[diagnostics.category]}
              </span>
            </div>
            <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono tabular-nums">
              {sessionRateInfo.title} / {diagnostics.audioEngine.pcmBitDepth}-bit DSP
            </span>
          </div>
          <p className="text-xs font-semibold">{diagnostics.summaryText}</p>
          <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
            Siguiente paso: {diagnostics.actionHint}
          </p>
          {diagnostics.audioEngine.sampleRateMismatchWarning && (
            <div
              role="alert"
              style={{
                borderColor: 'var(--case-accent-2)',
                color: 'var(--case-ink)',
                backgroundColor: 'var(--case-panel)',
              }}
              className="mt-1 p-2 rounded-[3px] border text-[11px] font-mono"
            >
              <strong>Desajuste de frecuencia:</strong> {diagnostics.audioEngine.sampleRateMismatchWarning}
            </div>
          )}
        </div>

        {/* System / Permission / Audio Engine Grid */}
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
          <div className="case-panel p-2.5 flex flex-col gap-1">
            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
              PERMISOS Y ENTORNO
            </div>
            <div className="font-mono text-[11px] tabular-nums">
              Permiso Micrófono:{' '}
              <strong className="uppercase">{diagnostics.environment.permissionState}</strong>
            </div>
            <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
              HTTPS/Localhost: {diagnostics.environment.secureContext ? 'OK' : 'BLOQUEADO'} · Policy:{' '}
              {diagnostics.environment.permissionsPolicyAllowed ? 'Permitido' : 'Bloqueado'}
            </div>
            <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
              getUserMedia: {diagnostics.environment.mediaDevicesAvailable ? 'Disponible' : 'No disponible'}
            </div>
          </div>

          <div className="case-panel p-2.5 flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
                MOTOR DE AUDIO
              </span>
              <span
                style={{ backgroundColor: engineBadge.bg, color: engineBadge.ink }}
                className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded-[2px]"
              >
                {diagnostics.audioEngine.status.toUpperCase()}
              </span>
            </div>
            <div className="font-mono text-[11px] tabular-nums">
              Backend: <strong>{diagnostics.audioEngine.backend}</strong> ({diagnostics.audioEngine.contextState})
            </div>
            <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px] tabular-nums">
              Sesión: <strong>{sessionRateInfo.badgeLabel}</strong> · Hardware: {diagnostics.audioEngine.deviceSampleRate} Hz → Motor {diagnostics.audioEngine.projectSampleRate} Hz
            </div>
            {onChangeSessionSampleRate && (
              <div className="flex flex-wrap items-center gap-1 mt-1" role="group" aria-label="Frecuencia de muestreo del proyecto">
                {SESSION_SAMPLE_RATES.map((sr) => {
                  const active = diagnostics.audioEngine.projectSampleRate === sr;
                  return (
                    <button
                      key={sr}
                      type="button"
                      data-testid={`diag-sr-${sr}`}
                      aria-pressed={active}
                      disabled={isTransportBusy}
                      onClick={() => void onChangeSessionSampleRate(sr)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent-2)',
                              color: 'var(--case-accent-2-ink)',
                              borderColor: 'var(--case-accent-2)',
                            }
                          : undefined
                      }
                      className="case-drawn-btn px-1.5 py-0.5 text-[10px] font-mono font-bold cursor-pointer disabled:opacity-50"
                    >
                      {(sr / 1000).toFixed(1).replace('.0', '')} kHz
                    </button>
                  );
                })}
                {isTransportBusy && (
                  <span style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px] font-mono">
                    (detené el transporte para cambiar Hz)
                  </span>
                )}
              </div>
            )}
            <div
              style={{
                color: diagnostics.audioEngine.srcActive ? 'var(--case-warn)' : 'var(--case-ok)',
              }}
              className="font-mono text-[10px] font-bold"
            >
              {diagnostics.audioEngine.srcActive
                ? 'SRC EN TIEMPO REAL ACTIVO (frecuencia distinta)'
                : 'EJECUCIÓN NATIVA (BYPASS SRC · 0 conversiones)'}
            </div>
            {diagnostics.audioEngine.error && (
              <div style={{ color: 'var(--case-danger)' }} className="font-mono text-[10px]">
                {diagnostics.audioEngine.error}
              </div>
            )}
          </div>

          <div className="case-panel p-2.5 flex flex-col gap-1">
            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
              DISPOSITIVOS ENUMERADOS (2–32+ CH)
            </div>
            <div className="font-mono text-[11px] tabular-nums">
              Entradas ({physicalInputs.length}):{' '}
              <strong>
                {diagnostics.micConnected
                  ? `${diagnostics.availablePhysicalInputs} ch activos`
                  : diagnostics.hasEnumeratedDevices
                  ? 'Enumeradas (sin flujo aún)'
                  : 'Pendiente'}
              </strong>
            </div>
            <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px] max-h-14 overflow-y-auto">
              {physicalInputs.length > 0
                ? physicalInputs.map((d) => (
                    <div key={d.deviceId} className="truncate">
                      • {d.label} ({d.channelCount} ch · {d.connected ? 'ACTIVA' : 'DETECTADA'}
                      {d.profileName ? ` · ${d.profileName}` : ''})
                    </div>
                  ))
                : 'Sin entradas físicas detectadas'}
            </div>
            <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px] truncate">
              Salidas ({diagnostics.detectedOutputs.length}):{' '}
              {diagnostics.detectedOutputs.map((o) => o.label).join(' · ') || 'Salida predeterminada del navegador'}
            </div>
          </div>
        </div>

        {/* Audio Interface Recognition & Per-Input Custom Labels */}
        {physicalInputs.length > 0 && (
          <div className="mt-3 case-panel p-3 flex flex-col gap-2 text-xs" data-testid="audio-interface-profiles-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-display font-bold">
                Interfaces Reconocidas y Etiquetas de Entradas Físicas
              </div>
              <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
                Las etiquetas son visuales y persisten localmente sin alterar el índice físico real Web Audio.
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {physicalInputs
                .filter((d) => d.deviceId !== 'default' || physicalInputs.length === 1)
                .map((dev) => {
                  const sig = dev.deviceSignature ?? `id:${dev.deviceId}`;
                  const inputs = dev.physicalInputs ?? [];
                  const hasCustom = inputs.some((inp) => Boolean(inp.customLabel));
                  const confidenceLabel =
                    dev.confidence === 'high'
                      ? 'PERFIL VERIFICADO'
                      : dev.confidence === 'medium'
                        ? 'PERFIL PARCIAL'
                        : 'GENÉRICO';
                  return (
                    <div
                      key={dev.deviceId}
                      style={{ borderColor: 'var(--case-border-muted)' }}
                      className="case-panel-soft p-2 border flex flex-col gap-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-[11px] truncate">
                            {dev.profileName ?? dev.label}
                          </div>
                          <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[9.5px] truncate">
                            {dev.label} · {dev.channelCount} ch · {dev.connected ? 'Conectada' : 'Detectada'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span
                            style={{
                              backgroundColor:
                                dev.confidence === 'high'
                                  ? 'var(--case-ok)'
                                  : dev.confidence === 'medium'
                                    ? 'var(--case-accent-2)'
                                    : 'var(--case-panel)',
                              color:
                                dev.confidence === 'high'
                                  ? 'var(--case-ok-ink)'
                                  : dev.confidence === 'medium'
                                    ? 'var(--case-accent-2-ink)'
                                    : 'var(--case-ink-muted)',
                            }}
                            className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded-[2px]"
                          >
                            {confidenceLabel}
                          </span>
                          {hasCustom && onResetInputCustomLabels && (
                            <button
                              type="button"
                              onClick={() => onResetInputCustomLabels(sig)}
                              className="case-drawn-btn px-1.5 py-0.5 text-[9px] font-mono cursor-pointer"
                            >
                              Restaurar
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col gap-1">
                        {inputs.map((inp) => (
                          <div key={inp.inputChannel} className="flex items-center gap-1.5 text-[10px] font-mono">
                            <span
                              style={{ color: 'var(--case-ink-muted)' }}
                              className="w-24 shrink-0 tabular-nums"
                              title={`Entrada lógica ${inp.inputChannel} -> MediaStream canal ${inp.webAudioChannelIndex}`}
                            >
                              EF {inp.inputChannel} → Ch {inp.webAudioChannelIndex}
                            </span>
                            {onUpdateInputCustomLabel ? (
                              <input
                                type="text"
                                aria-label={`Etiqueta personalizada ${dev.label} entrada ${inp.inputChannel}`}
                                value={inp.customLabel ?? ''}
                                placeholder={inp.defaultLabel ?? inp.label}
                                onChange={(e) =>
                                  onUpdateInputCustomLabel(sig, inp.inputChannel, e.target.value)
                                }
                                className="flex-1 min-w-0 px-1.5 py-0.5 rounded-[2px] border border-[var(--case-border-muted)] bg-[var(--case-panel)] text-[10px] font-mono"
                              />
                            ) : (
                              <span className="flex-1 min-w-0 truncate font-semibold">{inp.label}</span>
                            )}
                          </div>
                        ))}
                      </div>
                      {dev.channelCount >= 2 && (
                        <div
                          style={{ borderColor: 'var(--case-border-muted)' }}
                          className="mt-1 pt-1.5 border-t flex flex-wrap items-center justify-between gap-1.5 text-[9.5px] font-mono"
                        >
                          <span style={{ color: dev.physicalChannelMappingSwapped ? 'var(--case-accent-2)' : 'var(--case-ink-muted)' }}>
                            Mapeo central:{' '}
                            <strong>
                              {dev.physicalChannelMappingSwapped
                                ? 'INVERTIDO (EF1→Ch1, EF2→Ch0)'
                                : 'Estándar (EF1→Ch0, EF2→Ch1)'}
                            </strong>
                            {dev.physicalChannelMappingVerified ? ' · VERIFICADO' : ''}
                          </span>
                          <div className="flex items-center gap-1">
                            {onToggleStereoChannelSwap && (
                              <button
                                type="button"
                                data-testid={`toggle-swap-${dev.deviceId}`}
                                onClick={() => onToggleStereoChannelSwap(sig)}
                                className="case-drawn-btn px-1.5 py-0.5 text-[9px] font-mono font-bold cursor-pointer"
                              >
                                Invertir Ch0↔Ch1
                              </button>
                            )}
                            {dev.physicalChannelMappingSource &&
                              dev.physicalChannelMappingSource !== 'identity' &&
                              onResetPhysicalChannelMapping && (
                                <button
                                  type="button"
                                  data-testid={`reset-map-${dev.deviceId}`}
                                  onClick={() => onResetPhysicalChannelMapping(sig)}
                                  className="case-drawn-btn px-1.5 py-0.5 text-[9px] font-mono cursor-pointer"
                                >
                                  Restaurar mapa
                                </button>
                              )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* Performance Profile & Optional DSP Instrumentation */}
        <div className="mt-3 case-panel p-3 flex flex-col gap-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-display font-bold">
                Arquitectura DSP y Perfil de Latencia / Calidad
              </div>
              <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
                Hint: {activeProfileSpec.audioContextLatencyHint} · Buffer fallback:{' '}
                {activeProfileSpec.fallbackBufferSize} · OS máx:{' '}
                {activeProfileSpec.maxOversamplingFactor}× · Cinta:{' '}
                {activeProfileSpec.tapeInterpolationMode} · Telemetría:{' '}
                {activeProfileSpec.telemetryRateHz} Hz
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Perfil de rendimiento DSP">
              {PERFORMANCE_PROFILE_LIST.map((prof) => {
                const isActive = prof.id === activeProfileSpec.id;
                return (
                  <button
                    key={prof.id}
                    type="button"
                    aria-pressed={isActive}
                    disabled={!onSelectPerformanceProfile}
                    onClick={() => onSelectPerformanceProfile?.(prof.id)}
                    style={
                      isActive
                        ? {
                            backgroundColor: 'var(--case-accent-2)',
                            color: 'var(--case-accent-2-ink)',
                            borderColor: 'var(--case-accent-2)',
                          }
                        : undefined
                    }
                    className="case-drawn-btn px-2 py-1 text-[10px] font-mono font-bold cursor-pointer disabled:opacity-60"
                  >
                    {prof.label}
                  </button>
                );
              })}
            </div>
          </div>
          <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
            {activeProfileSpec.description}
          </p>

          {(() => {
            const lb = diagnostics.audioEngine.latencyBreakdown;
            const calDeviceId =
              lb.calibratedDeviceId ?? primaryPhysicalDev?.deviceId ?? 'default';
            const calDeviceLabel =
              primaryPhysicalDev?.profileName ?? primaryPhysicalDev?.label ?? calDeviceId;
            const anyDifferentialDelay = lb.perInputSlotDiagnostics.some(
              (slot) => slot.differentialDelaySamples > 0
            );
            const handleCopyLatencyReport = async () => {
              const payload = {
                capturedAtIso: new Date().toISOString(),
                machineId: diagnostics.machineId,
                backend: lb.backend,
                contextState: diagnostics.audioEngine.contextState,
                audioContextAvailable: lb.audioContextAvailable,
                deviceSampleRate: lb.deviceSampleRate,
                sessionSampleRate: lb.sessionSampleRate,
                srcActive: !lb.isNativeSampleRate,
                srcLatencySamples: lb.srcLatencySamples,
                srcLatencyMs: lb.srcLatencyMs,
                baseLatencyKnown: lb.baseLatencyKnown,
                baseLatencyMs: lb.baseLatencyMs,
                outputLatencySource: lb.outputLatencySource,
                reportedOutputLatencyMs: lb.reportedOutputLatencyMs,
                timestampOutputLatencyMs: lb.timestampOutputLatencyMs,
                hardwareOutputLatencyMs: lb.hardwareOutputLatencyMs,
                reportedCaptureLatencyKnown: lb.reportedCaptureLatencyKnown,
                reportedCaptureLatencyMs: lb.reportedCaptureLatencyMs,
                extraBackendBlockMs: lb.extraBackendBlockMs,
                pdcLatencySamples: lb.pdcLatencySamples,
                limiterLookaheadSamples: lb.limiterLookaheadSamples,
                appliedRecordCompensationSamples: lb.appliedRecordCompensationSamples,
                appliedRecordCompensationMs: lb.appliedRecordCompensationMs,
                monitoringOneWayMs: lb.monitoringOneWayMs,
                totalEstimatedMs: lb.totalEstimatedMs,
                hasPhysicalLoopbackMeasurement: lb.hasPhysicalLoopbackMeasurement,
                physicalLoopbackMeasurementValid: lb.physicalLoopbackMeasurementValid,
                latencyMeasurementStatus: lb.latencyMeasurementStatus,
                measuredRoundTripMs: lb.measuredRoundTripMs,
                measuredAtSampleRate: lb.measuredAtSampleRate,
                measuredOutputDeviceId: lb.measuredOutputDeviceId,
                sampleRateChangedSinceMeasurement: lb.sampleRateChangedSinceMeasurement,
                outputDeviceChangedSinceMeasurement: lb.outputDeviceChangedSinceMeasurement,
                residualIoOffsetMs: lb.residualIoOffsetMs,
                manualTrimMs: lb.manualTrimMs,
                perInputSlots: lb.perInputSlotDiagnostics,
              };
              try {
                if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                  await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
                  setLatencyReportCopied(true);
                  setTimeout(() => setLatencyReportCopied(false), 2200);
                }
              } catch {
                // Ignore clipboard permission errors in restricted contexts
              }
            };
            const handleMeasureLoopback = async () => {
              if (!onMeasureLoopbackLatency || loopbackMeasuring) return;
              setLoopbackMeasuring(true);
              setLoopbackStatus(null);
              try {
                const res = await onMeasureLoopbackLatency(calDeviceId);
                if (res.ok) {
                  setLoopbackStatus({
                    ok: true,
                    message: `Medición física loopback en ${res.deviceId}: ${res.measuredRoundTripMs?.toFixed(2) ?? '0.00'} ms ida/vuelta (offset residual ${res.residualIoOffsetMs?.toFixed(2) ?? '0.00'} ms · confianza ${Math.round((res.confidence ?? 0) * 100)}%).`,
                  });
                } else {
                  setLoopbackStatus({
                    ok: false,
                    message: res.error ?? 'No se pudo completar la medición loopback.',
                  });
                }
              } finally {
                setLoopbackMeasuring(false);
              }
            };
            const outputSourceLabel =
              lb.outputLatencySource === 'outputLatency'
                ? 'Fuente: AudioContext.outputLatency'
                : lb.outputLatencySource === 'getOutputTimestamp-fallback'
                  ? 'RESPALDO ACTIVO: getOutputTimestamp()'
                  : 'outputLatency y getOutputTimestamp() no disponibles';

            return (
              <div
                data-testid="latency-breakdown-panel"
                style={{ borderColor: 'var(--case-border-muted)' }}
                className="pt-2 border-t flex flex-col gap-2"
              >
                {/* Title & Physical Verification Distinction */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[10px] font-bold uppercase tracking-wide">
                      Diagnóstico de Latencia Real y Compensación
                    </span>
                    <span
                      data-testid="latency-verification-badge"
                      style={
                        lb.hasPhysicalLoopbackMeasurement
                          ? {
                              backgroundColor: lb.physicalLoopbackMeasurementValid
                                ? 'var(--case-ok)'
                                : 'var(--case-accent-2)',
                              color: lb.physicalLoopbackMeasurementValid
                                ? 'var(--case-ok-ink)'
                                : 'var(--case-accent-2-ink)',
                            }
                          : {
                              backgroundColor: 'var(--case-accent-2)',
                              color: 'var(--case-accent-2-ink)',
                            }
                      }
                      className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded-[2px]"
                    >
                      {lb.hasPhysicalLoopbackMeasurement
                        ? lb.physicalLoopbackMeasurementValid
                          ? `MEDICIÓN FÍSICA LOOPBACK VERIFICADA (${lb.measuredRoundTripMs?.toFixed(2)} ms)`
                          : lb.sampleRateChangedSinceMeasurement
                            ? `MEDICIÓN LOOPBACK INVALIDADA (${lb.measuredAtSampleRate} Hz ≠ ${lb.deviceSampleRate} Hz)`
                            : lb.outputDeviceChangedSinceMeasurement
                              ? 'MEDICIÓN LOOPBACK INVALIDADA (CAMBIO DE DISPOSITIVO DE SALIDA)'
                              : 'MEDICIÓN LOOPBACK INVALIDADA (RECALIBRAR)'
                        : 'SOLO ESTIMACIÓN / REPORTES API (SIN MEDICIÓN FÍSICA)'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px] tabular-nums">
                      Dispositivo: <strong>{lb.deviceSampleRate} Hz</strong> · Sesión: <strong>{lb.sessionSampleRate} Hz</strong> ·{' '}
                      Backend: <strong>{lb.backend}</strong>
                    </span>
                    <button
                      type="button"
                      data-testid="copy-latency-report-btn"
                      onClick={() => void handleCopyLatencyReport()}
                      className="case-drawn-btn px-1.5 py-0.5 text-[9.5px] font-mono cursor-pointer"
                    >
                      {latencyReportCopied ? 'Copiado JSON' : 'Copiar JSON'}
                    </button>
                  </div>
                </div>

                {!lb.audioContextAvailable && (
                  <div
                    data-testid="latency-ctx-uninitialized-notice"
                    style={{
                      borderColor: 'var(--case-accent-2)',
                      color: 'var(--case-ink-muted)',
                    }}
                    className="case-panel-soft px-2 py-1.5 border text-[10px] font-mono"
                  >
                    Información de latencia de hardware no disponible · AudioContext aún sin inicializar ({diagnostics.audioEngine.contextState}): iniciá reproducción o pulsá &ldquo;Conectar / Detectar Placa&rdquo; para leer <code>baseLatency</code>, <code>outputLatency</code> y <code>getOutputTimestamp()</code> reales del navegador.
                  </div>
                )}

                {/* Detailed Reported API vs Engine Calculated Breakdown */}
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 font-mono text-[10.5px] tabular-nums">
                  <div className="case-panel-soft p-2">
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      CAPTURA ADC {lb.reportedCaptureLatencyKnown ? '(track)' : '(no rep.)'}
                    </div>
                    <div className="font-bold">
                      {lb.reportedCaptureLatencyKnown
                        ? `${lb.reportedCaptureLatencyMs.toFixed(2)} ms`
                        : 'No reportado'}
                    </div>
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
                      MediaStreamTrack.getSettings().latency
                    </div>
                  </div>
                  <div className="case-panel-soft p-2">
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      BASE / SALIDA DAC
                    </div>
                    <div className="font-bold">
                      {lb.baseLatencyKnown ? `${lb.baseLatencyMs.toFixed(1)}` : 'N/D'} +{' '}
                      {lb.outputLatencySource !== 'unavailable'
                        ? `${lb.hardwareOutputLatencyMs.toFixed(1)} ms`
                        : 'N/D'}
                    </div>
                    <div
                      data-testid="latency-output-source-note"
                      style={{
                        color:
                          lb.outputLatencySource === 'getOutputTimestamp-fallback'
                            ? 'var(--case-accent-2)'
                            : 'var(--case-ink-muted)',
                      }}
                      className="text-[9px]"
                    >
                      {outputSourceLabel}
                    </div>
                    {lb.outputLatencySource === 'outputLatency' &&
                      lb.timestampOutputLatencyMs !== null && (
                        <div style={{ color: 'var(--case-ink-muted)' }} className="text-[8.5px]">
                          getOutputTimestamp aux: {lb.timestampOutputLatencyMs.toFixed(2)} ms
                        </div>
                      )}
                  </div>
                  <div className="case-panel-soft p-2">
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      BLOQUE ({lb.internalBlockSize} smp)
                    </div>
                    <div className="font-bold">{lb.internalBlockMs.toFixed(2)} ms</div>
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
                      {lb.backend === 'audioworklet'
                        ? 'Incluido en baseLatency (+0 ms)'
                        : `Fallback +${lb.extraBackendBlockMs.toFixed(2)} ms`}
                    </div>
                  </div>
                  <div className="case-panel-soft p-2">
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      SRC · PDC ({lb.pdcLatencySamples}) · LIM ({lb.limiterLookaheadSamples})
                    </div>
                    <div className="font-bold">
                      {lb.isNativeSampleRate
                        ? 'SRC 0 smp'
                        : `SRC ${lb.srcLatencySamples} smp (${lb.srcLatencyMs.toFixed(2)} ms)`}
                    </div>
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
                      {lb.isNativeSampleRate
                        ? `Bypass SRC · DSP ${(lb.pdcLatencyMs + lb.limiterLookaheadMs).toFixed(2)} ms`
                        : `In ${lb.srcInputLatencyMs.toFixed(2)} + Out ${lb.srcOutputLatencyMs.toFixed(2)} ms`}
                    </div>
                  </div>
                  <div className="case-panel-soft p-2">
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      COMP. GRABACIÓN
                    </div>
                    <div className="font-bold" data-testid="latency-record-comp-ms">
                      {lb.appliedRecordCompensationMs.toFixed(2)} ms ({lb.appliedRecordCompensationSamples} smp)
                    </div>
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
                      {lb.audioContextAvailable
                        ? 'Aplicada al índice de cinta'
                        : '0 smp hasta abrir AudioContext'}
                    </div>
                  </div>
                  <div className="case-panel-soft p-2">
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      MON. / TOTAL EST.
                    </div>
                    <div className="font-bold">
                      {lb.audioContextAvailable
                        ? `${lb.monitoringOneWayMs.toFixed(1)} / ${lb.totalEstimatedMs.toFixed(2)} ms`
                        : 'No disponible'}
                    </div>
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
                      {!lb.audioContextAvailable
                        ? 'Requiere AudioContext activo'
                        : lb.hardwareIoLatencyFullyReported
                          ? 'Valores estimados de software'
                          : 'Estimación parcial (APIs no reportadas)'}
                    </div>
                  </div>
                </div>

                {/* Per-Input Differential Latency & Stream Reporting */}
                <div
                  data-testid="per-input-latency-panel"
                  className="case-panel-soft p-2 border border-[var(--case-border-muted)] flex flex-col gap-1.5 font-mono text-[10px] tabular-nums"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold">
                      Retardo Diferencial por Entrada (Entradas Simultáneas)
                    </span>
                    <span style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      {anyDifferentialDelay
                        ? 'Alineación diferencial activa hacia entrada más lenta'
                        : 'Bypass 0-copy (0 smp de retardo diferencial)'}
                    </span>
                  </div>
                  {lb.perInputSlotDiagnostics.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {lb.perInputSlotDiagnostics.map((slot) => (
                        <div
                          key={`${slot.channelIndex}-${slot.deviceId}`}
                          style={{ borderColor: 'var(--case-border-muted)' }}
                          className="px-2 py-1 border rounded-[2px] flex flex-wrap items-center justify-between gap-1 bg-[var(--case-panel)]"
                        >
                          <div className="min-w-0">
                            <span className="font-bold">CH {slot.channelIndex + 1}</span>{' '}
                            <span style={{ color: 'var(--case-ink-muted)' }}>
                              ({slot.deviceLabel})
                            </span>
                            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9px]">
                              getSettings().latency:{' '}
                              <strong>
                                {slot.reportedLatencyMs !== null
                                  ? `${slot.reportedLatencyMs.toFixed(2)} ms`
                                  : 'No reportado'}
                              </strong>{' '}
                              · cal/trim {slot.calibrationOffsetMs.toFixed(2)} ms
                            </div>
                          </div>
                          <span
                            style={{
                              color:
                                slot.differentialDelaySamples > 0
                                  ? 'var(--case-accent-2)'
                                  : 'var(--case-ok)',
                            }}
                            className="font-bold shrink-0"
                          >
                            {slot.differentialDelaySamples > 0
                              ? `+${slot.differentialDelaySamples} smp (${slot.differentialDelayMs.toFixed(2)} ms)`
                              : '0 smp (ref.)'}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                      Sin entradas externas conectadas todavía (0 smp · bypass 0-copy).
                    </div>
                  )}
                </div>

                {/* Calibration Controls (Physical Loopback Measurement vs Manual Trim) */}
                <div
                  data-testid="latency-calibration-controls"
                  className="case-panel-soft p-2 border border-[var(--case-border-muted)] flex flex-col gap-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-[10px]">
                      <strong>Calibración por dispositivo ({calDeviceLabel}):</strong>{' '}
                      <span style={{ color: 'var(--case-ink-muted)' }}>
                        método <strong>{lb.calibrationMethod}</strong> ·{' '}
                        {lb.hasPhysicalLoopbackMeasurement
                          ? `loopback medido ${lb.measuredRoundTripMs?.toFixed(2)} ms (@ ${lb.measuredAtSampleRate ?? lb.deviceSampleRate} Hz) · `
                          : 'sin medición física aún · '}
                        offset residual <strong>{lb.residualIoOffsetMs.toFixed(2)} ms</strong> · trim manual{' '}
                        <strong>{lb.manualTrimMs.toFixed(2)} ms</strong>
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {onSetLatencyManualTrim && (
                        <label className="flex items-center gap-1 font-mono text-[10px]">
                          <span>Trim (ms):</span>
                          <input
                            type="number"
                            step={0.5}
                            min={-250}
                            max={250}
                            data-testid="latency-manual-trim-input"
                            value={lb.manualTrimMs}
                            onChange={(e) => {
                              const parsed = Number(e.target.value);
                              if (Number.isFinite(parsed)) {
                                onSetLatencyManualTrim(calDeviceId, parsed, calDeviceLabel);
                              }
                            }}
                            className="w-16 px-1 py-0.5 rounded-[2px] border border-[var(--case-border-muted)] bg-[var(--case-panel)] text-[10px] font-mono tabular-nums"
                          />
                        </label>
                      )}
                      {onMeasureLoopbackLatency && (
                        <button
                          type="button"
                          data-testid="latency-measure-loopback-btn"
                          disabled={loopbackMeasuring || isTransportBusy}
                          onClick={() => void handleMeasureLoopback()}
                          className="case-drawn-btn-accent px-2 py-0.5 text-[10px] font-mono font-bold cursor-pointer disabled:opacity-50"
                        >
                          {loopbackMeasuring ? 'Midiendo...' : 'Medir Loopback'}
                        </button>
                      )}
                      {onResetLatencyCalibration && (lb.calibrationMethod !== 'none' || lb.manualTrimMs !== 0 || lb.calibrationOffsetMs !== 0) && (
                        <button
                          type="button"
                          data-testid="latency-reset-calibration-btn"
                          onClick={() => onResetLatencyCalibration(calDeviceId)}
                          className="case-drawn-btn px-2 py-0.5 text-[10px] font-mono cursor-pointer"
                        >
                          Restablecer
                        </button>
                      )}
                    </div>
                  </div>
                  {lb.sampleRateChangedSinceMeasurement && (
                    <div
                      data-testid="latency-invalidated-rate-notice"
                      style={{ color: 'var(--case-accent-2)' }}
                      className="font-mono text-[9.5px] font-bold"
                    >
                      Atención: el loopback físico se midió a {lb.measuredAtSampleRate} Hz, pero el dispositivo opera a {lb.deviceSampleRate} Hz. La compensación residual fue invalidada (0 ms); volvé a medir.
                    </div>
                  )}
                  {lb.outputDeviceChangedSinceMeasurement && (
                    <div
                      data-testid="latency-invalidated-output-notice"
                      style={{ color: 'var(--case-accent-2)' }}
                      className="font-mono text-[9.5px] font-bold"
                    >
                      Atención: cambió el dispositivo de salida respecto a la medición loopback anterior. La compensación residual fue invalidada (0 ms); volvé a medir.
                    </div>
                  )}
                  <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[9.5px]">
                    La calibración es opcional, se guarda por deviceId y solo compensa grabaciones futuras (nunca modifica tomas previas).
                  </div>
                  {loopbackStatus && (
                    <div
                      style={{
                        color: loopbackStatus.ok ? 'var(--case-ok)' : 'var(--case-danger)',
                      }}
                      className="font-mono text-[10px]"
                    >
                      {loopbackStatus.message}
                    </div>
                  )}
                </div>
                <div
                  data-testid="monitoring-latency-comparison"
                  className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1 text-[10.5px]"
                >
                  <div className="case-panel-soft p-2 border border-[var(--case-border-muted)]">
                    <div className="font-mono font-bold">
                      Monitoreo Directo por Hardware (~0.0 ms USB)
                    </div>
                    <p style={{ color: 'var(--case-ink-muted)' }} className="mt-0.5">
                      Control físico Direct / MIX en la interfaz de audio. Sin latencia de buffer ni Web Audio, pero sin procesamiento de preamps, EQ, insertos ni cinta de C.A.S.E.
                    </p>
                  </div>
                  <div className="case-panel-soft p-2 border border-[var(--case-border-muted)]">
                    <div className="font-mono font-bold tabular-nums">
                      Monitoreo Procesado por Software C.A.S.E. (~{lb.monitoringOneWayMs.toFixed(2)} ms · {lb.totalEstimatedMs.toFixed(2)} ms est.)
                    </div>
                    <p style={{ color: 'var(--case-ink-muted)' }} className="mt-0.5">
                      Activa MON + IN/CH en el canal para escuchar la cadena completa del portaestudio; sujeto al retardo acumulado de captura ADC, base/salida DAC, SRC y ruteo activo.
                    </p>
                  </div>
                </div>
              </div>
            );
          })()}

          <div
            style={{ borderColor: 'var(--case-border-muted)' }}
            className="pt-2 border-t flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={perfEnabled}
                disabled={!onTogglePerformanceInstrumentation}
                onClick={() => onTogglePerformanceInstrumentation?.(!perfEnabled)}
                style={
                  perfEnabled
                    ? {
                        backgroundColor: 'var(--case-ok)',
                        color: 'var(--case-ok-ink)',
                        borderColor: 'var(--case-ok)',
                      }
                    : undefined
                }
                className="case-drawn-btn px-2 py-1 text-[10px] font-mono font-bold cursor-pointer disabled:opacity-60"
              >
                {perfEnabled
                  ? 'Instrumentación DSP: ACTIVA'
                  : 'Instrumentación DSP: OFF (0% overhead)'}
              </button>
              {perfEnabled && onResetPerformanceStats && (
                <button
                  type="button"
                  onClick={onResetPerformanceStats}
                  className="case-drawn-btn px-2 py-1 text-[10px] font-mono cursor-pointer"
                >
                  Reiniciar contadores
                </button>
              )}
            </div>
            {!perfEnabled && (
              <span style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
                Sin lecturas de reloj ni sobrecarga en el hilo de audio cuando está desactivada.
              </span>
            )}
          </div>

          {perfEnabled && perfStats && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 font-mono text-[10.5px] tabular-nums">
              <div className="case-panel-soft p-2">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                  CARGA CPU DSP
                </div>
                <div className="font-bold">
                  {perfStats.cpuLoadPercent.toFixed(1)}%{' '}
                  <span style={{ color: 'var(--case-ink-muted)' }} className="font-normal">
                    (pico {perfStats.peakCpuLoadPercent.toFixed(1)}%)
                  </span>
                </div>
              </div>
              <div className="case-panel-soft p-2">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                  TIEMPO POR BLOQUE
                </div>
                <div className="font-bold">
                  {perfStats.avgBlockMs.toFixed(3)} ms{' '}
                  <span style={{ color: 'var(--case-ink-muted)' }} className="font-normal">
                    (máx {perfStats.maxBlockMs.toFixed(3)} / {perfStats.budgetMs.toFixed(2)})
                  </span>
                </div>
              </div>
              <div className="case-panel-soft p-2">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                  BLOQUES / XRUNS
                </div>
                <div className="font-bold">
                  {perfStats.blockCount} blk ·{' '}
                  <span
                    style={{
                      color: perfStats.overrunCount > 0 ? 'var(--case-danger)' : 'inherit',
                    }}
                  >
                    {perfStats.overrunCount} overruns
                  </span>
                </div>
              </div>
              <div className="case-panel-soft p-2">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                  CADENAS ROUTING
                </div>
                <div className="font-bold">
                  {perfStats.vectorizedLinearChains} vec · {perfStats.idleGatedChains} idle /{' '}
                  {perfStats.activeRoutingChains} act
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Live Stream Channel Probe & 2-Step Physical Calibration */}
        {(onInspectStreamChannels || liveProbe) && (
          <div
            className="mt-3 case-panel p-3 flex flex-col gap-2 text-xs"
            data-testid="stream-channel-probe-panel"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-display font-bold">
                  Sonda Real de Captura del Stream y Calibración Física (PCM)
                </div>
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
                  Mide muestras reales de Ch0 / Ch1 (RMS, Pico, Energía y Correlación) sin depender de getSettings().
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onInspectStreamChannels && (
                  <button
                    type="button"
                    data-testid="probe-live-stream-btn"
                    onClick={runLiveProbe}
                    className="case-drawn-btn-accent px-2 py-1 text-[10px] font-mono font-bold cursor-pointer"
                  >
                    Medir Stream en Vivo
                  </button>
                )}
                {onInspectStreamChannels && onCalibratePhysicalInputs && (
                  <>
                    <button
                      type="button"
                      data-testid="probe-capture-ef1-btn"
                      onClick={() => capturePhysicalStep(1)}
                      className="case-drawn-btn px-2 py-1 text-[10px] font-mono font-bold cursor-pointer"
                    >
                      {probeCapture1 ? '✓ Paso 1 (EF1 Mic/Line)' : 'Paso 1: Señal solo en EF1'}
                    </button>
                    <button
                      type="button"
                      data-testid="probe-capture-ef2-btn"
                      onClick={() => capturePhysicalStep(2)}
                      className="case-drawn-btn px-2 py-1 text-[10px] font-mono font-bold cursor-pointer"
                    >
                      {probeCapture2 ? '✓ Paso 2 (EF2 Line/Inst)' : 'Paso 2: Señal solo en EF2'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {liveProbe && (
              <div className="flex flex-col gap-2">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2 font-mono text-[10.5px] tabular-nums">
                  {liveProbe.channels.map((chMetric) => (
                    <div key={chMetric.streamChannelIndex} className="case-panel-soft p-2">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold">MediaStream Ch {chMetric.streamChannelIndex}</span>
                        <span
                          style={{
                            color: chMetric.signalPresent ? 'var(--case-ok)' : 'var(--case-ink-muted)',
                          }}
                          className="font-bold text-[9.5px]"
                        >
                          {chMetric.signalPresent ? 'SEÑAL PRESENTE' : 'SIN SEÑAL'}
                        </span>
                      </div>
                      <div>
                        RMS: <strong>{chMetric.rms.toFixed(4)}</strong> · Pico:{' '}
                        <strong>{chMetric.peak.toFixed(4)}</strong>
                      </div>
                      <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                        Energía: {chMetric.energy.toFixed(4)} · Media: {chMetric.meanEnergy.toExponential(2)}
                      </div>
                    </div>
                  ))}
                  {liveProbe.pairCorrelations[0] && (
                    <div className="case-panel-soft p-2">
                      <div className="font-bold">Correlación Ch0 ↔ Ch1</div>
                      <div>
                        Lag 0: <strong>{liveProbe.pairCorrelations[0].zeroLagCorrelation.toFixed(3)}</strong> · Máx:{' '}
                        <strong>{liveProbe.pairCorrelations[0].maxAbsLagCorrelation.toFixed(3)}</strong>
                      </div>
                      <div style={{ color: 'var(--case-ink-muted)' }} className="text-[9.5px]">
                        Ratio Ch0/Ch1: {Number.isFinite(liveProbe.pairCorrelations[0].rmsRatioDb) ? `${liveProbe.pairCorrelations[0].rmsRatioDb.toFixed(1)} dB` : '∞'} · {liveProbe.classification}
                      </div>
                    </div>
                  )}
                </div>
                <div style={{ color: 'var(--case-ink-muted)' }} className="font-mono text-[10px]">
                  Diagnóstico de sonda: <strong style={{ color: 'var(--case-ink)' }}>{liveProbe.diagnosisSummary}</strong>
                </div>
              </div>
            )}

            {calibrationResult && (
              <div
                style={{
                  borderColor:
                    calibrationResult.status === 'verified-direct' ||
                    calibrationResult.status === 'verified-swapped'
                      ? 'var(--case-ok)'
                      : 'var(--case-accent-2)',
                }}
                className="case-panel-soft p-2 border font-mono text-[10.5px]"
              >
                <strong>Resultado de calibración ({calibrationResult.status}):</strong>{' '}
                {calibrationResult.summary}
              </div>
            )}
          </div>
        )}

        {/* Per-Channel Signal & Routing Table */}
        <div className="mt-3 case-panel p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="text-xs font-display font-bold">
              Estado por Canal (CH 1–{diagnostics.channels.length}): Entrada Física, Señal Viva, Grabación y Monitoreo
            </div>
            {(() => {
              const streamIds = Array.from(
                new Set(
                  diagnostics.channels
                    .map((c) => c.routingAudit?.streamId)
                    .filter((id): id is string => Boolean(id && id !== 'virtual:test-synth'))
                )
              );
              const anyImplicitDefault = diagnostics.channels.some(
                (c) =>
                  c.assignedDeviceId === 'default' &&
                  diagnostics.detectedInputs.some((d) => !d.isVirtual && d.deviceId !== 'default')
              );
              if (streamIds.length <= 1 && !anyImplicitDefault) return null;
              return (
                <span
                  style={{
                    backgroundColor: 'var(--case-accent-2)',
                    color: 'var(--case-accent-2-ink)',
                  }}
                  className="px-2 py-0.5 text-[9.5px] font-mono font-bold rounded-[2px]"
                >
                  {streamIds.length > 1
                    ? `ALERTA · ${streamIds.length} MediaStreams externos distintos activos entre canales`
                    : 'ALERTA · Algún canal sigue apuntando a default existiendo interfaz física'}
                </span>
              );
            })()}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr
                  style={{ borderColor: 'var(--case-border)', color: 'var(--case-ink-muted)' }}
                  className="border-b-[1.5px] font-mono text-[10px]"
                >
                  <th className="py-1.5 pr-2">Canal</th>
                  <th className="py-1.5 pr-2">Modo / Entrada Física Asignada</th>
                  <th className="py-1.5 pr-2">Señal Entrante</th>
                  <th className="py-1.5 pr-2">Grabación</th>
                  <th className="py-1.5 pr-2">Monitoreo</th>
                  <th className="py-1.5">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--case-border-muted)]">
                {diagnostics.channels.map((ch) => {
                  const badge = getStatusBadgeProps(ch.status);
                  const peakPct = Math.min(100, Math.round(ch.liveSignalPeak * 100));
                  const ra = ch.routingAudit;
                  return (
                    <tr key={ch.channelNumber}>
                      <td className="py-2 pr-2 font-mono font-bold tabular-nums">
                        CH {ch.channelNumber}
                      </td>
                      <td className="py-2 pr-2">
                        <div className="font-mono font-semibold">
                          {SOURCE_LABELS[ch.inputSelect]} ·{' '}
                          {ch.assignedInputLabel || `Entrada física ${ch.assignedInputChannel}`}
                        </div>
                        <div
                          style={{ color: 'var(--case-ink-muted)' }}
                          className="text-[10px] font-mono truncate max-w-[260px]"
                        >
                          {ch.assignedDeviceLabel} · EF {ch.assignedInputChannel}
                          {ch.streamConnected ? ` (${ch.availableDeviceChannels} ch)` : ''}
                        </div>
                        {ra && (
                          <div
                            style={{ color: 'var(--case-ink-muted)' }}
                            className="text-[9px] font-mono tabular-nums truncate max-w-[330px]"
                            title={`streamId=${ra.streamId ?? 'none'} · effective=${ra.effectiveDeviceId} · profile=${ra.detectedProfileId ?? 'generic'} · mapping=${ra.mappingSource ?? 'default-identity'}`}
                          >
                            EF{ra.selectedInputChannel} → Ch{ra.mediaStreamChannelIndex ?? '–'} → split {ra.splitterOutputIndex ?? '–'}→merge {ra.mergerInputIndex} · {ra.mappingSwapped ? 'MAP:INV' : 'MAP:DIR'} · {ra.streamId ? ra.streamId.slice(0, 12) : 'sin-stream'} · {ra.connectionState}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-2 font-mono tabular-nums">
                        <div>
                          Pico: {ch.liveSignalPeak.toFixed(3)}{' '}
                          <span style={{ color: 'var(--case-ink-muted)' }}>
                            ({ch.signalVerified ? 'flujo real' : 'sin señal'})
                          </span>
                        </div>
                        <div
                          style={{ backgroundColor: 'var(--case-well)' }}
                          className="w-24 h-1.5 rounded-[1px] overflow-hidden mt-1"
                        >
                          <div
                            style={{
                              width: `${peakPct}%`,
                              backgroundColor: ch.signalVerified ? 'var(--case-ok)' : 'var(--case-accent-2)',
                            }}
                            className="h-full"
                          />
                        </div>
                      </td>
                      <td className="py-2 pr-2 font-mono tabular-nums">
                        {ch.recArmed
                          ? `ARMADO → Pista ${ch.armedTracks.join(',')}`
                          : 'DESARMADO'}
                      </td>
                      <td className="py-2 pr-2 font-mono tabular-nums">
                        {ch.monitorEnabled
                          ? `MON ON · ${MON_SOURCE_LABELS[ch.monitorSource]} · ${Math.round(ch.monitorLevel * 100)}%`
                          : 'MON OFF'}
                      </td>
                      <td className="py-2">
                        <span
                          style={{ backgroundColor: badge.bg, color: badge.ink }}
                          className="inline-block px-1.5 py-0.5 text-[9px] font-mono font-bold rounded-[2px]"
                        >
                          {badge.label}
                        </span>
                        <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] mt-0.5">
                          {ch.statusText}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Outputs & Manual Physical Checks */}
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
          {[
            {
              title: `LINE OUT L/R (Master ${(diagnostics.outputs.masterFader * 100).toFixed(0)}%)`,
              sev: diagnostics.outputs.lineOutStatus,
              note: diagnostics.outputs.lineOutNote,
            },
            {
              title: `PHONES (${(diagnostics.outputs.phonesLevel * 100).toFixed(0)}% · ${diagnostics.outputs.monitoringMode.toUpperCase()})`,
              sev: diagnostics.outputs.phonesStatus,
              note: diagnostics.outputs.phonesNote,
            },
            {
              title: `Exportación WAV 24-bit / ${sessionRateInfo.shortLabel}`,
              sev: diagnostics.outputs.mixdownWavStatus,
              note: diagnostics.outputs.mixdownWavNote,
            },
          ].map((outItem) => {
            const b = getStatusBadgeProps(outItem.sev);
            return (
              <div key={outItem.title} className="case-panel p-2.5 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-[11px]">{outItem.title}</span>
                  <span
                    style={{ backgroundColor: b.bg, color: b.ink }}
                    className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded-[2px]"
                  >
                    {outItem.sev === 'green' ? 'VERDE' : outItem.sev === 'red' ? 'ROJO' : 'AMARILLO'}
                  </span>
                </div>
                <p style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  {outItem.note}
                </p>
              </div>
            );
          })}
        </div>

        {/* Guided Windows + PreSonus AudioBox GO Checklist */}
        <div className="mt-3 case-panel p-3">
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-xs font-display font-bold">
              Protocolo Guiado en Windows · PreSonus AudioBox GO (2×2 USB)
            </span>
            <span
              style={{ backgroundColor: 'var(--case-accent-2)', color: 'var(--case-accent-2-ink)' }}
              className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded-[2px]"
            >
              PASOS MANUALES REQUERIDOS
            </span>
          </div>
          <ol className="flex flex-col gap-1.5 text-[11px]">
            {physicalSteps.map((p) => (
              <li
                key={p.step}
                style={{ borderColor: 'var(--case-border-muted)' }}
                className="case-panel-soft p-2 border"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{p.step}</span>
                  <span style={{ color: 'var(--case-accent-2)' }} className="font-mono text-[10px]">
                    [{p.note}]
                  </span>
                </div>
                <p style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] mt-0.5">
                  {p.detail}
                </p>
              </li>
            ))}
          </ol>
        </div>

        {/* MIDI Hardware Controller Readiness */}
        {midiStatus && (
          <div className="mt-3 case-panel p-3 flex flex-col gap-2 text-xs" data-testid="midi-controller-section">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-display font-bold">
                  Controladores MIDI Físicos · {midiStatus.profileName}
                </div>
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] font-mono">
                  Web MIDI: {midiStatus.supported ? 'Disponible' : 'No soportado'} · Entradas:{' '}
                  {midiStatus.inputs.length > 0
                    ? midiStatus.inputs.map((i) => i.name).join(', ')
                    : 'Ninguna conectada'}
                  {midiStatus.lastEventLabel ? ` · Último: ${midiStatus.lastEventLabel}` : ''}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onOpenMidiConfigurator && (
                  <button
                    type="button"
                    data-testid="open-midi-config-from-diag-btn"
                    onClick={onOpenMidiConfigurator}
                    className="case-drawn-btn-accent px-2.5 py-1 text-[10.5px] font-mono font-bold cursor-pointer"
                  >
                    Configurar MIDI
                  </button>
                )}
                {onConnectMidi && !midiStatus.active && (
                  <button
                    type="button"
                    data-testid="connect-midi-btn"
                    onClick={() => void onConnectMidi()}
                    className="case-drawn-btn px-2.5 py-1 text-[10.5px] font-mono font-bold cursor-pointer"
                  >
                    Conectar Web MIDI
                  </button>
                )}
                {onDisconnectMidi && midiStatus.active && (
                  <button
                    type="button"
                    onClick={onDisconnectMidi}
                    className="case-drawn-btn px-2.5 py-1 text-[10.5px] font-mono cursor-pointer"
                  >
                    Desconectar MIDI
                  </button>
                )}
                {onResetMidiMappings && (
                  <button
                    type="button"
                    onClick={onResetMidiMappings}
                    className="case-drawn-btn px-2 py-1 text-[10px] font-mono cursor-pointer"
                  >
                    Mapa CC estándar
                  </button>
                )}
              </div>
            </div>

            {onMidiLearn && (() => {
              const fallbackItems: Array<{ target: CaseMidiControlTarget; label: string }> = [
                { target: 'ch:1:fader', label: 'CH 1 Fader' },
                { target: 'ch:2:fader', label: 'CH 2 Fader' },
                { target: 'ch:3:fader', label: 'CH 3 Fader' },
                { target: 'ch:4:fader', label: 'CH 4 Fader' },
                { target: 'master:fader', label: 'Master' },
                { target: 'transport:play', label: 'Play' },
                { target: 'transport:stop', label: 'Stop' },
                { target: 'transport:punch', label: 'Punch CC64' },
                { target: 'automation:toggle-enabled', label: 'Auto ON/OFF' },
              ];
              const quickItems = midiAssignableTargets
                ? [
                    ...midiAssignableTargets.filter((t) =>
                      /^ch:\d+:fader$/.test(t.target)
                    ),
                    ...midiAssignableTargets.filter((t) =>
                      t.target === 'master:fader' ||
                      t.target === 'transport:play' ||
                      t.target === 'transport:stop' ||
                      t.target === 'transport:punch' ||
                      t.target === 'automation:toggle-enabled'
                    ),
                  ].slice(0, 10)
                : fallbackItems;
              return (
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                  <span style={{ color: 'var(--case-ink-muted)' }}>MIDI Learn rápido:</span>
                  {quickItems.map((item) => {
                    const learning = midiStatus.learnTarget === item.target;
                    return (
                      <button
                        key={item.target}
                        type="button"
                        onClick={() => onMidiLearn(learning ? null : item.target)}
                        style={
                          learning
                            ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                            : undefined
                        }
                        className="case-drawn-btn px-1.5 py-0.5 cursor-pointer"
                      >
                        {learning ? `Mové CC (${item.label})...` : item.label}
                      </button>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
};
