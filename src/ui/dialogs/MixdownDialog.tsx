import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getSessionSampleRateInfo,
  resolveSessionSampleRate,
  SessionSampleRate,
} from '../../audio/AudioStandard';
import type { SupportedFlacBitDepth } from '../../audio/flacEncoder';
import type { SupportedMp3Bitrate, SupportedMp3Mode } from '../../audio/mp3Encoder';
import type { SupportedWavBitDepth } from '../../audio/wavEncoder';
import type {
  MixdownSessionStateSnapshot,
  OfflineMixdownProgress,
  OfflineMixdownReadiness,
  RealtimeMixdownStatus,
} from '../../engine/AudioEngine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { ExternalStereoSupport, StereoTrackPair } from '../../session/ExternalMixdown';
import {
  computeLevelMatchGainDb,
  createDefaultMixdownExportConfig,
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  exportMixdownFromMaster,
  formatFileSizeBytes,
  formatMixdownDuration,
  formatMixdownPathPreview,
  isFileSystemDirectoryPickerSupported,
  isFileSystemSavePickerSupported,
  MixdownAudioMetrics,
  MixdownExportConfig,
  MixdownExportReceipt,
  MixdownFormat,
  MixdownSampleRate,
  MixdownStoragePreferences,
  MixdownVersionRecord,
  pickMixdownDestinationDirectory,
  sanitizeMixdownFilename,
  sanitizeSubfolderPath,
  shouldApplyDitherForConfig,
} from '../../session/MixdownExporter';
import {
  deleteMixdownVersionFromDb,
  listExternalMixdownsFromDb,
  listMixdownVersionsFromDb,
  loadMixdownStoragePrefsFromDb,
  saveExternalMixdownToDb,
  saveMixdownStoragePrefsToDb,
  saveMixdownVersionToDb,
} from '../../session/SessionPersistence';

type MixdownDialogTab = 'capture' | 'versions' | 'export' | 'external';

interface MixdownDialogProps {
  open: boolean;
  hardwareConfig?: PortastudioHardwareConfig;
  sessionId?: string;
  cassetteId?: string;
  projectName?: string;
  cassetteLabel?: string;
  sessionSampleRate?: SessionSampleRate;
  realtimeStatus?: RealtimeMixdownStatus;
  onGetRealtimeStatus?: () => RealtimeMixdownStatus;
  automationActiveCount?: number;
  automationEnabled?: boolean;
  onClose: () => void;
  onAnalyzeOfflineMixdown?: () => OfflineMixdownReadiness;
  onRenderMixdown: (
    deviceUsed: string,
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      includeEffectTails?: boolean;
      exportConfig?: MixdownExportConfig;
    }
  ) => {
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
    versionRecord?: MixdownVersionRecord;
    metrics?: MixdownAudioMetrics;
    warnings?: string[];
    tailSecondsAdded?: number;
  };
  onRenderMixdownAsync?: (
    deviceUsed: string,
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      includeEffectTails?: boolean;
      exportConfig?: MixdownExportConfig;
      signal?: AbortSignal;
      onProgress?: (progress: OfflineMixdownProgress) => void;
    }
  ) => Promise<{
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
    versionRecord?: MixdownVersionRecord;
    metrics?: MixdownAudioMetrics;
    warnings?: string[];
    tailSecondsAdded?: number;
  }>;
  onStartRealtimeMixdown?: () => { ok: boolean; error?: string };
  onStopRealtimeMixdown?: (
    deviceUsed: string,
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      exportConfig?: MixdownExportConfig;
    }
  ) => {
    ok: boolean;
    error?: string;
    wavBlob?: Blob;
    externalSupport?: ExternalStereoSupport;
    durationSeconds: number;
    metrics?: MixdownAudioMetrics;
    versionRecord?: MixdownVersionRecord;
  };
  onApplyMixdownVersion?: (version: MixdownVersionRecord) => { ok: boolean; error?: string };
  onCaptureSessionMixSnapshot?: () => MixdownSessionStateSnapshot;
  onRestoreSessionMixSnapshot?: (snapshot: MixdownSessionStateSnapshot) => { ok: boolean; error?: string };
  onPlayTransport?: () => Promise<void> | void;
  onStopTransport?: () => void;
  onReRecordExternalToTracks: (
    support: ExternalStereoSupport,
    pair: StereoTrackPair
  ) => { tracksWritten: [number, number] };
}

function formatDbfs(val: number): string {
  if (!Number.isFinite(val) || val <= -119) return '-∞ dBFS';
  return `${val >= 0 ? '+' : ''}${val.toFixed(1)} dBFS`;
}

function formatLufs(val: number): string {
  if (!Number.isFinite(val) || val <= -69.5) return '-∞ LUFS';
  return `${val.toFixed(1)} LUFS`;
}

export const MixdownDialog: React.FC<MixdownDialogProps> = ({
  open,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  sessionId,
  cassetteId,
  projectName = 'C.A.S.E. Session',
  cassetteLabel = 'Cassette Master',
  sessionSampleRate = 48000,
  realtimeStatus,
  onGetRealtimeStatus,
  automationActiveCount = 0,
  automationEnabled = false,
  onClose,
  onAnalyzeOfflineMixdown,
  onRenderMixdown,
  onRenderMixdownAsync,
  onStartRealtimeMixdown,
  onStopRealtimeMixdown,
  onApplyMixdownVersion,
  onCaptureSessionMixSnapshot,
  onRestoreSessionMixSnapshot,
  onPlayTransport,
  onStopTransport,
  onReRecordExternalToTracks,
}) => {
  const [activeTab, setActiveTab] = useState<MixdownDialogTab>('capture');
  const [mode, setMode] = useState<'offline' | 'realtime'>('offline');
  const [minimizedLiveBar, setMinimizedLiveBar] = useState(false);

  const [deviceUsed, setDeviceUsed] = useState('Grabador Estéreo CrO₂ (Soporte Externo)');
  const [mixNameInput, setMixNameInput] = useState('');
  const [mixNotesInput, setMixNotesInput] = useState('');
  const [includeEffectTails, setIncludeEffectTails] = useState(true);
  const [readiness, setReadiness] = useState<OfflineMixdownReadiness | null>(null);
  const [isRenderingOffline, setIsRenderingOffline] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState<OfflineMixdownProgress | null>(null);
  const offlineAbortRef = useRef<AbortController | null>(null);

  const [versions, setVersions] = useState<MixdownVersionRecord[]>([]);
  const [selectedMasterId, setSelectedMasterId] = useState<string | null>(null);
  const [referenceVersionId, setReferenceVersionId] = useState<string | null>(null);
  const [abSlotAId, setAbSlotAId] = useState<string | null>(null);
  const [abSlotBId, setAbSlotBId] = useState<string | null>(null);
  const [originalSessionBackup, setOriginalSessionBackup] =
    useState<MixdownSessionStateSnapshot | null>(null);

  const [savedSupports, setSavedSupports] = useState<ExternalStereoSupport[]>([]);
  const [targetPair, setTargetPair] = useState<StereoTrackPair>('1-2');

  const [storagePrefs, setStoragePrefs] = useState<MixdownStoragePreferences>(
    DEFAULT_MIXDOWN_STORAGE_PREFERENCES
  );
  const [defaultFolderDraft, setDefaultFolderDraft] = useState(
    DEFAULT_MIXDOWN_STORAGE_PREFERENCES.defaultFolderLabel
  );
  const [subfolderInput, setSubfolderInput] = useState('');
  const [filenameInput, setFilenameInput] = useState('Mixdown v1');

  const [exportConfig, setExportConfig] = useState<MixdownExportConfig>(() =>
    createDefaultMixdownExportConfig({
      projectName,
      mixName: 'Mixdown v1',
      versionNumber: 1,
      cassetteLabel,
      sampleRate: resolveSessionSampleRate(sessionSampleRate),
    })
  );
  const [showMetadataEditor, setShowMetadataEditor] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const exportAbortRef = useRef<AbortController | null>(null);
  const [lastReceipt, setLastReceipt] = useState<MixdownExportReceipt | null>(null);
  const [pendingOverwriteExport, setPendingOverwriteExport] = useState<{
    config: MixdownExportConfig;
    filenameBase: string;
    subfolder: string;
    useSaveFilePicker?: boolean;
  } | null>(null);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastDownloadUrl, setLastDownloadUrl] = useState<string | null>(null);
  const [liveRt, setLiveRt] = useState<RealtimeMixdownStatus>(
    () =>
      realtimeStatus ?? {
        recording: false,
        durationSeconds: 0,
        sampleCount: 0,
        hasRecordedTake: false,
      }
  );

  // ---- A/B/C/D Web Audio Comparator State ----
  const [abPlaying, setAbPlaying] = useState(false);
  const [abActiveVersionId, setAbActiveVersionId] = useState<string | null>(null);
  const [abOffsetSeconds, setAbOffsetSeconds] = useState(0);
  const [abLevelMatch, setAbLevelMatch] = useState(true);
  const abCtxRef = useRef<AudioContext | null>(null);
  const abSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const abGainRef = useRef<GainNode | null>(null);
  const abStartTimeRef = useRef<number>(0);
  const abStartOffsetRef = useRef<number>(0);
  const abRafRef = useRef<number | null>(null);

  const stopAbPlayback = useCallback((preserveOffset = false) => {
    if (abRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(abRafRef.current);
      abRafRef.current = null;
    }
    if (abSourceRef.current) {
      try {
        abSourceRef.current.onended = null;
        abSourceRef.current.stop();
        abSourceRef.current.disconnect();
      } catch {
        // ignore already stopped
      }
      abSourceRef.current = null;
    }
    if (preserveOffset && abCtxRef.current) {
      const elapsed = Math.max(0, abCtxRef.current.currentTime - abStartTimeRef.current);
      setAbOffsetSeconds(abStartOffsetRef.current + elapsed);
    } else if (!preserveOffset) {
      setAbOffsetSeconds(0);
    }
    setAbPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      stopAbPlayback(false);
      if (abCtxRef.current) {
        void abCtxRef.current.close().catch(() => {});
        abCtxRef.current = null;
      }
    };
  }, [stopAbPlayback]);

  useEffect(() => {
    if (!open) {
      offlineAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      stopAbPlayback(false);
      setMinimizedLiveBar(false);
      abGainRef.current = null;
      if (abCtxRef.current) {
        void abCtxRef.current.close().catch(() => {});
        abCtxRef.current = null;
      }
    }
  }, [open, stopAbPlayback]);

  useEffect(() => {
    if (realtimeStatus) {
      setLiveRt(realtimeStatus);
      if (realtimeStatus.lastError) {
        setErrorMsg(`Error en captura en tiempo real: ${realtimeStatus.lastError}`);
      }
    }
  }, [realtimeStatus]);

  useEffect(() => {
    if (!open || !onGetRealtimeStatus) return;
    setLiveRt(onGetRealtimeStatus());
    if (!liveRt.recording) return;
    const timer = window.setInterval(() => {
      const next = onGetRealtimeStatus();
      setLiveRt(next);
      if (next.lastError) {
        setErrorMsg(`Error en captura en tiempo real: ${next.lastError}`);
      }
    }, 120);
    return () => window.clearInterval(timer);
  }, [open, liveRt.recording, onGetRealtimeStatus]);

  useEffect(() => {
    if (!open) return;
    if (onAnalyzeOfflineMixdown) {
      setReadiness(onAnalyzeOfflineMixdown());
    }
    void listExternalMixdownsFromDb().then(setSavedSupports).catch(() => {});
    void loadMixdownStoragePrefsFromDb()
      .then((prefs) => {
        setStoragePrefs(prefs);
        setDefaultFolderDraft(prefs.defaultFolderLabel);
        setSubfolderInput(prefs.lastSubfolder || '');
        if (prefs.abSlotAId) setAbSlotAId(prefs.abSlotAId);
        if (prefs.abSlotBId) setAbSlotBId(prefs.abSlotBId);
      })
      .catch(() => {});
    void listMixdownVersionsFromDb(
      sessionId || cassetteId ? { sessionId, cassetteId } : undefined
    )
      .then((loaded) => {
        setVersions(loaded);
        if (loaded.length > 0) {
          setSelectedMasterId((prev) =>
            prev && loaded.some((v) => v.id === prev) ? prev : loaded[0].id
          );
          setReferenceVersionId((prev) =>
            prev && loaded.some((v) => v.id === prev) ? prev : loaded[loaded.length - 1].id
          );
          setAbActiveVersionId((prev) =>
            prev && loaded.some((v) => v.id === prev) ? prev : loaded[0].id
          );
          setAbSlotAId((prev) =>
            prev && loaded.some((v) => v.id === prev) ? prev : loaded[loaded.length - 1].id
          );
          setAbSlotBId((prev) =>
            prev && loaded.some((v) => v.id === prev)
              ? prev
              : loaded.length > 1
              ? loaded[0].id
              : loaded[0].id
          );
        }
      })
      .catch(() => {});
  }, [open, sessionId, cassetteId, onAnalyzeOfflineMixdown]);

  useEffect(() => {
    return () => {
      if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
    };
  }, [lastDownloadUrl]);

  const nextVersionNumber = useMemo(() => {
    if (versions.length === 0) return 1;
    return Math.max(...versions.map((v) => v.versionNumber || 0)) + 1;
  }, [versions]);

  useEffect(() => {
    if (open && !mixNameInput) {
      setMixNameInput(`Mix ${String.fromCharCode(64 + Math.min(26, nextVersionNumber))} (v${nextVersionNumber})`);
    }
  }, [open, nextVersionNumber, mixNameInput]);

  const selectedMaster = useMemo(
    () => versions.find((v) => v.id === selectedMasterId) ?? versions[0] ?? null,
    [versions, selectedMasterId]
  );

  const referenceVersion = useMemo(
    () => versions.find((v) => v.id === referenceVersionId) ?? versions[versions.length - 1] ?? null,
    [versions, referenceVersionId]
  );

  const abActiveVersion = useMemo(
    () => versions.find((v) => v.id === abActiveVersionId) ?? versions[0] ?? null,
    [versions, abActiveVersionId]
  );

  const versionA = useMemo(
    () =>
      versions.find((v) => v.id === abSlotAId) ??
      versions[versions.length - 1] ??
      null,
    [versions, abSlotAId]
  );

  const versionB = useMemo(
    () =>
      versions.find((v) => v.id === abSlotBId) ??
      (versions.length > 1 ? versions[0] : versions[0]) ??
      null,
    [versions, abSlotBId]
  );

  const activeSessionRate = resolveSessionSampleRate(sessionSampleRate);
  const activeRateInfo = getSessionSampleRateInfo(activeSessionRate);
  const masterRate = resolveSessionSampleRate(selectedMaster?.sampleRate ?? activeSessionRate);
  const masterRateInfo = getSessionSampleRateInfo(masterRate);

  useEffect(() => {
    if (!selectedMaster) {
      setFilenameInput('Mixdown v1');
      setExportConfig((prev) => ({
        ...prev,
        sampleRate: activeSessionRate,
      }));
      return;
    }
    setFilenameInput(selectedMaster.name || `mixdown-v${selectedMaster.versionNumber}`);
    const resolvedMasterRate = resolveSessionSampleRate(
      selectedMaster.sampleRate ?? activeSessionRate
    );
    if (selectedMaster.exportConfig) {
      const parsed = JSON.parse(JSON.stringify(selectedMaster.exportConfig)) as MixdownExportConfig;
      setExportConfig({
        ...parsed,
        sampleRate: resolveSessionSampleRate(parsed.sampleRate, resolvedMasterRate),
      });
    } else {
      setExportConfig((prev) => ({
        ...prev,
        sampleRate: resolvedMasterRate,
        metadata: {
          ...prev.metadata,
          projectName: projectName || prev.metadata.projectName,
          mixName: selectedMaster.name,
          album: selectedMaster.cassetteLabel || cassetteLabel,
          versionNumber: selectedMaster.versionNumber,
        },
      }));
    }
  }, [selectedMaster, projectName, cassetteLabel, activeSessionRate]);

  // Compute gain compensation for active A/B version relative to reference
  const currentAbGainDb = useMemo(() => {
    if (!abLevelMatch || !abActiveVersion || !referenceVersion) return 0;
    return computeLevelMatchGainDb(
      abActiveVersion.metrics.integratedLufs,
      referenceVersion.metrics.integratedLufs
    );
  }, [abLevelMatch, abActiveVersion, referenceVersion]);

  // Update live Web Audio gain immediately when toggling level-match during audition
  useEffect(() => {
    if (abGainRef.current && abCtxRef.current) {
      const linearGain = Math.pow(10, currentAbGainDb / 20);
      abGainRef.current.gain.setTargetAtTime(linearGain, abCtxRef.current.currentTime, 0.015);
    }
  }, [currentAbGainDb]);

  const startAbPlaybackAt = useCallback(
    async (version: MixdownVersionRecord, offsetSec: number) => {
      if (typeof window === 'undefined') return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        setErrorMsg('Este navegador no soporta AudioContext para audición A/B.');
        return;
      }
      stopAbPlayback(false);

      if (!abCtxRef.current) {
        abCtxRef.current = new AudioCtx();
      }
      const ctx = abCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const len = Math.min(version.leftChannel.length, version.rightChannel.length);
      if (len <= 0) return;

      const audioBuf = ctx.createBuffer(
        2,
        len,
        resolveSessionSampleRate(version.sampleRate, activeSessionRate)
      );
      audioBuf.copyToChannel(new Float32Array(version.leftChannel.subarray(0, len)), 0);
      audioBuf.copyToChannel(new Float32Array(version.rightChannel.subarray(0, len)), 1);

      const safeOffset = Math.max(0, Math.min(Math.max(0, audioBuf.duration - 0.05), offsetSec));
      const source = ctx.createBufferSource();
      source.buffer = audioBuf;

      const gain = ctx.createGain();
      const refVer = referenceVersion ?? version;
      const compDb = abLevelMatch
        ? computeLevelMatchGainDb(version.metrics.integratedLufs, refVer.metrics.integratedLufs)
        : 0;
      gain.gain.value = Math.pow(10, compDb / 20);

      source.connect(gain);
      gain.connect(ctx.destination);

      source.onended = () => {
        if (abSourceRef.current === source) {
          abSourceRef.current = null;
          setAbPlaying(false);
          setAbOffsetSeconds(0);
          if (abRafRef.current !== null) {
            window.cancelAnimationFrame(abRafRef.current);
            abRafRef.current = null;
          }
        }
      };

      abStartTimeRef.current = ctx.currentTime;
      abStartOffsetRef.current = safeOffset;
      abSourceRef.current = source;
      abGainRef.current = gain;

      source.start(0, safeOffset);
      setAbActiveVersionId(version.id);
      setAbOffsetSeconds(safeOffset);
      setAbPlaying(true);

      const tick = () => {
        if (!abCtxRef.current || !abSourceRef.current) return;
        const pos = Math.min(
          audioBuf.duration,
          abStartOffsetRef.current + Math.max(0, abCtxRef.current.currentTime - abStartTimeRef.current)
        );
        setAbOffsetSeconds(pos);
        abRafRef.current = window.requestAnimationFrame(tick);
      };
      abRafRef.current = window.requestAnimationFrame(tick);
    },
    [abLevelMatch, referenceVersion, stopAbPlayback]
  );

  const handleSwitchAbVersion = async (version: MixdownVersionRecord) => {
    if (abPlaying && abCtxRef.current) {
      const currentPos =
        abStartOffsetRef.current + Math.max(0, abCtxRef.current.currentTime - abStartTimeRef.current);
      const safePos = currentPos >= version.durationSeconds - 0.05 ? 0 : currentPos;
      await startAbPlaybackAt(version, safePos);
    } else {
      setAbActiveVersionId(version.id);
      setAbOffsetSeconds((prev) => Math.min(prev, Math.max(0, version.durationSeconds - 0.05)));
    }
  };

  if (!open) return null;

  const persistVersionAndSupport = async (params: {
    wavBlob: Blob;
    support: ExternalStereoSupport;
    versionRecord?: MixdownVersionRecord;
    note: string;
  }) => {
    await saveExternalMixdownToDb(params.support).catch(() => {});
    const updatedSupports = await listExternalMixdownsFromDb().catch(() => savedSupports);
    setSavedSupports(updatedSupports);

    if (params.versionRecord) {
      await saveMixdownVersionToDb(params.versionRecord).catch(() => {});
      setVersions((prev) => {
        const filtered = prev.filter((v) => v.id !== params.versionRecord!.id);
        return [params.versionRecord!, ...filtered];
      });
      setSelectedMasterId(params.versionRecord.id);
      setAbActiveVersionId(params.versionRecord.id);
      setReferenceVersionId((prev) => prev ?? params.versionRecord!.id);
      if (!abSlotAId) {
        setAbSlotAId(params.versionRecord.id);
      } else if (!abSlotBId || abSlotBId === abSlotAId) {
        setAbSlotBId(params.versionRecord.id);
      }
      setMixNameInput(
        `Mix ${String.fromCharCode(64 + Math.min(26, params.versionRecord.versionNumber + 1))} (v${
          params.versionRecord.versionNumber + 1
        })`
      );
      setMixNotesInput('');
    }

    if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
    const url = URL.createObjectURL(params.wavBlob);
    setLastDownloadUrl(url);
    setErrorMsg(null);
    setStatusMsg(params.note);
  };

  const handleExportOffline = async () => {
    if (isRenderingOffline) return;
    const abortCtrl = new AbortController();
    offlineAbortRef.current = abortCtrl;
    setIsRenderingOffline(true);
    setOfflineProgress({ phase: 'render', fraction: 0.02 });
    try {
      setErrorMsg(null);
      const chosenName =
        mixNameInput.trim() || `Mix ${String.fromCharCode(64 + Math.min(26, nextVersionNumber))} (v${nextVersionNumber})`;
      const renderOpts = {
        versionNumber: nextVersionNumber,
        mixName: chosenName,
        notes: mixNotesInput,
        includeEffectTails,
        exportConfig: {
          ...exportConfig,
          metadata: {
            ...exportConfig.metadata,
            projectName,
            mixName: chosenName,
            versionNumber: nextVersionNumber,
            album: cassetteLabel,
          },
        },
      };
      const res = onRenderMixdownAsync
        ? await onRenderMixdownAsync(deviceUsed, {
            ...renderOpts,
            signal: abortCtrl.signal,
            onProgress: (p) => setOfflineProgress(p),
          })
        : onRenderMixdown(deviceUsed, renderOpts);
      const tailNote =
        res.tailSecondsAdded && res.tailSecondsAdded > 0.05
          ? ` (cola FX +${res.tailSecondsAdded.toFixed(2)} s preservada)`
          : '';
      await persistVersionAndSupport({
        wavBlob: res.wavBlob,
        support: res.externalSupport,
        versionRecord: res.versionRecord,
        note: `Mixdown offline "${chosenName}" capturado (${res.externalSupport.durationSeconds.toFixed(
          2
        )} s${tailNote}) a ${activeRateInfo.shortLabel} / 24-bit PCM Master.`,
      });
    } catch (err) {
      const isAbort =
        err !== null &&
        typeof err === 'object' &&
        'name' in err &&
        (err as { name?: unknown }).name === 'AbortError';
      if (isAbort) {
        setErrorMsg(null);
        setStatusMsg('Mixdown offline cancelado de forma segura sin alterar la sesión ni la cinta.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'No se pudo renderizar el mixdown offline.');
      }
    } finally {
      offlineAbortRef.current = null;
      setIsRenderingOffline(false);
      setOfflineProgress(null);
    }
  };

  const handleCancelOfflineRender = () => {
    offlineAbortRef.current?.abort();
  };

  const handleStartRealtime = async (autoPlay: boolean) => {
    if (!onStartRealtimeMixdown) return;
    setErrorMsg(null);
    const res = onStartRealtimeMixdown();
    if (!res.ok) {
      setErrorMsg(res.error ?? 'No se pudo iniciar la captura en tiempo real.');
      return;
    }
    setStatusMsg(
      autoPlay
        ? 'Captura en tiempo real activa y transporte en PLAY. Minimizá el diálogo si querés mover faders, EQ, AUX, mute o automatización en vivo.'
        : 'Captura de mezcla en tiempo real armada. Pulsá PLAY para grabar el pasaje.'
    );
    if (autoPlay) {
      try {
        await onPlayTransport?.();
      } catch (err) {
        onStopRealtimeMixdown?.(deviceUsed, { versionNumber: nextVersionNumber });
        setErrorMsg(
          err instanceof Error
            ? `No se pudo iniciar el transporte para la captura en tiempo real: ${err.message}`
            : 'No se pudo iniciar el transporte para la captura en tiempo real.'
        );
      }
    }
  };

  const handleStopRealtime = async () => {
    if (!onStopRealtimeMixdown) return;
    onStopTransport?.();
    setMinimizedLiveBar(false);
    const chosenName =
      mixNameInput.trim() || `Mix ${String.fromCharCode(64 + Math.min(26, nextVersionNumber))} (v${nextVersionNumber})`;
    const res = onStopRealtimeMixdown(deviceUsed, {
      versionNumber: nextVersionNumber,
      mixName: chosenName,
      notes: mixNotesInput,
      exportConfig: {
        ...exportConfig,
        metadata: {
          ...exportConfig.metadata,
          projectName,
          mixName: chosenName,
          versionNumber: nextVersionNumber,
          album: cassetteLabel,
        },
      },
    });
    if (!res.ok || !res.wavBlob || !res.externalSupport) {
      setErrorMsg(res.error ?? 'No se capturó audio durante la toma en tiempo real.');
      return;
    }
    await persistVersionAndSupport({
      wavBlob: res.wavBlob,
      support: res.externalSupport,
      versionRecord: res.versionRecord,
      note: `Mixdown en tiempo real "${chosenName}" guardado (${res.durationSeconds.toFixed(
        2
      )} s, pico ${res.metrics ? formatDbfs(res.metrics.peakDbfs) : '—'}, RMS ${
        res.metrics ? formatDbfs(res.metrics.rmsDbfs) : '—'
      }).`,
    });
  };

  const handleReimport = (support: ExternalStereoSupport) => {
    try {
      const res = onReRecordExternalToTracks(support, targetPair);
      setErrorMsg(null);
      setStatusMsg(
        `Soporte externo "${support.title}" regrabado en pistas mono ${res.tracksWritten[0]} y ${res.tracksWritten[1]} (Gen 2).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo regrabar sobre el cassette actual.');
    }
  };

  const handlePickDirectory = async () => {
    const res = await pickMixdownDestinationDirectory();
    if (res.cancelled) return;
    if (!res.ok || !res.handle) {
      setErrorMsg(res.error ?? 'No se pudo seleccionar la carpeta de destino.');
      return;
    }
    const nextPrefs: MixdownStoragePreferences = {
      ...storagePrefs,
      lastFolderLabel: res.folderLabel || res.handle.name || 'Carpeta OS',
      directoryHandle: res.handle,
    };
    setStoragePrefs(nextPrefs);
    await saveMixdownStoragePrefsToDb(nextPrefs).catch(() => {});
    setErrorMsg(null);
    setStatusMsg(`Carpeta de destino actualizada: ${nextPrefs.lastFolderLabel}`);
  };

  const handleSaveDefaultFolder = async () => {
    const cleanDefault = defaultFolderDraft.trim() || 'C.A.S.E. Mixdowns';
    const nextPrefs: MixdownStoragePreferences = {
      ...storagePrefs,
      defaultFolderLabel: cleanDefault,
      lastFolderLabel: cleanDefault,
      lastSubfolder: sanitizeSubfolderPath(subfolderInput),
    };
    setStoragePrefs(nextPrefs);
    await saveMixdownStoragePrefsToDb(nextPrefs).catch(() => {});
    setErrorMsg(null);
    setStatusMsg(`Ubicación predeterminada guardada: "${cleanDefault}".`);
  };

  const handleResetToDefaultFolder = async () => {
    const nextPrefs: MixdownStoragePreferences = {
      ...storagePrefs,
      lastFolderLabel: storagePrefs.defaultFolderLabel,
      directoryHandle: null,
    };
    setStoragePrefs(nextPrefs);
    await saveMixdownStoragePrefsToDb(nextPrefs).catch(() => {});
    setErrorMsg(null);
    setStatusMsg(`Restaurada carpeta predeterminada: "${nextPrefs.defaultFolderLabel}".`);
  };

  const runSingleExport = async (params: {
    cfg: MixdownExportConfig;
    filenameBase: string;
    subfolder: string;
    allowOverwrite: boolean;
    useSaveFilePicker?: boolean;
  }) => {
    if (!selectedMaster) {
      setErrorMsg('Primero capturá o seleccioná una versión de mixdown Master.');
      return;
    }
    const abortCtrl = new AbortController();
    exportAbortRef.current = abortCtrl;
    setIsExporting(true);
    setExportProgress(0.05);
    setErrorMsg(null);
    setPendingOverwriteExport(null);

    try {
      const cfgWithDate: MixdownExportConfig = {
        ...params.cfg,
        metadata: {
          ...params.cfg.metadata,
          exportDateIso: new Date().toISOString(),
        },
      };
      const result = await exportMixdownFromMaster(
        selectedMaster.leftChannel,
        selectedMaster.rightChannel,
        masterRate,
        cfgWithDate,
        storagePrefs,
        {
          mixVersionId: selectedMaster.id,
          filenameBase: params.filenameBase,
          subfolder: params.subfolder,
          allowOverwrite: params.allowOverwrite,
          triggerDownload: true,
          useSaveFilePicker: params.useSaveFilePicker,
          signal: abortCtrl.signal,
          onProgress: (p) => setExportProgress(p),
        }
      );

      if (result.cancelled) {
        setStatusMsg('Exportación cancelada de forma segura sin alterar el Master ni la sesión.');
        return;
      }

      if (result.requiresOverwriteConfirm) {
        setPendingOverwriteExport({
          config: cfgWithDate,
          filenameBase: params.filenameBase,
          subfolder: params.subfolder,
          useSaveFilePicker: params.useSaveFilePicker,
        });
        setLastReceipt(result.receipt);
        setErrorMsg(result.receipt.errorMessage ?? 'Archivo existente: confirmá sobrescritura.');
        return;
      }

      setStoragePrefs(result.updatedStoragePrefs);
      await saveMixdownStoragePrefsToDb(result.updatedStoragePrefs).catch(() => {});
      setLastReceipt(result.receipt);

      if (result.receipt.status === 'ok') {
        const updatedVersion: MixdownVersionRecord = {
          ...selectedMaster,
          exportConfig: cfgWithDate,
          exports: [result.receipt, ...selectedMaster.exports],
        };
        await saveMixdownVersionToDb(updatedVersion).catch(() => {});
        setVersions((prev) => prev.map((v) => (v.id === updatedVersion.id ? updatedVersion : v)));
        if (result.blob) {
          if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
          setLastDownloadUrl(URL.createObjectURL(result.blob));
        }
        setStatusMsg(
          `Exportado ${result.receipt.filename} (${formatFileSizeBytes(result.receipt.fileSizeBytes)}) en ${result.receipt.targetPath}.`
        );
      } else {
        setErrorMsg(result.receipt.errorMessage ?? 'Error durante la exportación.');
      }
    } finally {
      exportAbortRef.current = null;
      setIsExporting(false);
      setExportProgress(0);
    }
  };

  const handleBatchExportPack = async () => {
    if (!selectedMaster) return;
    const abortCtrl = new AbortController();
    exportAbortRef.current = abortCtrl;
    setIsExporting(true);
    setExportProgress(0.05);
    setErrorMsg(null);
    let workingPrefs = storagePrefs;
    let workingVersion = selectedMaster;
    const receipts: MixdownExportReceipt[] = [];

    const specs: MixdownExportConfig[] = [
      { ...exportConfig, format: 'wav', sampleRate: masterRate, wavBitDepth: 24, dither: false },
      { ...exportConfig, format: 'flac', sampleRate: masterRate, flacBitDepth: 24, dither: false },
      {
        ...exportConfig,
        format: 'mp3',
        sampleRate: resolveSessionSampleRate(exportConfig.sampleRate, masterRate),
        mp3Mode: 'cbr',
        mp3BitrateKbps: 320,
        dither: false,
      },
    ];

    try {
      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        if (abortCtrl.signal.aborted) break;
        const res = await exportMixdownFromMaster(
          selectedMaster.leftChannel,
          selectedMaster.rightChannel,
          masterRate,
          {
            ...spec,
            metadata: { ...exportConfig.metadata, exportDateIso: new Date().toISOString() },
          },
          workingPrefs,
          {
            mixVersionId: selectedMaster.id,
            filenameBase: filenameInput,
            subfolder: subfolderInput,
            allowOverwrite: true,
            triggerDownload: true,
            signal: abortCtrl.signal,
            onProgress: (p) => setExportProgress((i + p) / specs.length),
          }
        );
        if (res.cancelled) {
          setStatusMsg('Pack multi-formato cancelado de forma segura.');
          break;
        }
        workingPrefs = res.updatedStoragePrefs;
        receipts.push(res.receipt);
        if (res.receipt.status === 'ok') {
          workingVersion = {
            ...workingVersion,
            exports: [res.receipt, ...workingVersion.exports],
          };
        }
      }
      setStoragePrefs(workingPrefs);
      await saveMixdownStoragePrefsToDb(workingPrefs).catch(() => {});
      await saveMixdownVersionToDb(workingVersion).catch(() => {});
      setVersions((prev) => prev.map((v) => (v.id === workingVersion.id ? workingVersion : v)));
      setLastReceipt(receipts[receipts.length - 1] ?? null);
      if (!abortCtrl.signal.aborted) {
        const okCount = receipts.filter((r) => r.status === 'ok').length;
        setStatusMsg(
          `Pack multi-formato completado desde el mismo Master ${masterRateInfo.shortLabel} float32: ${okCount}/${receipts.length} archivos verificados (WAV 24/${masterRate === 44100 ? '44.1' : '48'} + FLAC 24 + MP3 320).`
        );
      }
    } finally {
      exportAbortRef.current = null;
      setIsExporting(false);
      setExportProgress(0);
    }
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
  };

  const handleAssignAbSlot = async (slot: 'A' | 'B', ver: MixdownVersionRecord) => {
    if (slot === 'A') {
      setAbSlotAId(ver.id);
    } else {
      setAbSlotBId(ver.id);
    }
    const nextPrefs: MixdownStoragePreferences = {
      ...storagePrefs,
      abSlotAId: slot === 'A' ? ver.id : abSlotAId,
      abSlotBId: slot === 'B' ? ver.id : abSlotBId,
    };
    setStoragePrefs(nextPrefs);
    await saveMixdownStoragePrefsToDb(nextPrefs).catch(() => {});
    setStatusMsg(`Versión "${ver.name}" fijada en Ranura ${slot}.`);
  };

  const handleToggleSlotAB = async () => {
    if (!versionA || !versionB) return;
    const target = abActiveVersion?.id === versionA.id ? versionB : versionA;
    await handleSwitchAbVersion(target);
  };

  const handleDeleteVersion = async (ver: MixdownVersionRecord) => {
    if (abActiveVersionId === ver.id) {
      stopAbPlayback(false);
    }
    await deleteMixdownVersionFromDb(ver.id).catch(() => {});
    setVersions((prev) => prev.filter((v) => v.id !== ver.id));
    setStatusMsg(`Versión "${ver.name}" eliminada. Las pistas originales de la cinta permanecen intactas.`);
  };

  const handleApplyVersionToConsole = (ver: MixdownVersionRecord) => {
    if (!onApplyMixdownVersion) return;
    if (onCaptureSessionMixSnapshot && !originalSessionBackup) {
      setOriginalSessionBackup(onCaptureSessionMixSnapshot());
    }
    const res = onApplyMixdownVersion(ver);
    if (!res.ok) {
      setErrorMsg(res.error ?? 'No se pudo cargar la configuración de mezcla en la consola.');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(
      `Cargada mezcla y automatización de "${ver.name}" en la consola sin modificar la cinta original.`
    );
  };

  const handleRestoreOriginalSession = () => {
    if (!originalSessionBackup || !onRestoreSessionMixSnapshot) return;
    const res = onRestoreSessionMixSnapshot(originalSessionBackup);
    if (!res.ok) {
      setErrorMsg(res.error ?? 'No se pudo restaurar el estado original de la sesión.');
      return;
    }
    setOriginalSessionBackup(null);
    setErrorMsg(null);
    setStatusMsg('Sesión original previa a la comparación A/B restaurada sin alterar la cinta.');
  };

  const nrLabel =
    hardwareConfig.noiseReduction.system === 'dolby-c'
      ? 'Dolby C Type II'
      : hardwareConfig.noiseReduction.system === 'dolby-b'
      ? 'Dolby B'
      : 'DBX';

  const effectiveSampleRate: MixdownSampleRate = resolveSessionSampleRate(
    exportConfig.sampleRate,
    masterRate
  );

  const destinationPreview = formatMixdownPathPreview(
    storagePrefs,
    subfolderInput,
    filenameInput,
    exportConfig.format
  );

  // ---- Compact Non-Blocking Floating Bar for Live Realtime Mixing ----
  if (minimizedLiveBar) {
    const rtPeakDb =
      liveRt.peakLinear && liveRt.peakLinear > 1e-6 ? 20 * Math.log10(liveRt.peakLinear) : -120;
    return (
      <div
        role="region"
        aria-label="Barra de Mixdown en Tiempo Real"
        data-testid="realtime-mixdown-floating-bar"
        className="case-chassis fixed bottom-4 right-4 z-50 w-[340px] sm:w-[410px] p-3 shadow-2xl"
        style={{ color: 'var(--case-ink)' }}
      >
        <div className="flex items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--case-border-muted)' }}>
          <div className="flex items-center gap-2 text-xs font-display font-bold">
            <span
              className="inline-block w-2.5 h-2.5 rounded-full"
              style={{
                backgroundColor: liveRt.recording ? 'var(--case-danger)' : 'var(--case-ink-muted)',
              }}
            />
            <span>MIXDOWN EN TIEMPO REAL</span>
          </div>
          <button
            type="button"
            onClick={() => setMinimizedLiveBar(false)}
            className="case-drawn-btn px-2 py-0.5 text-[11px] font-mono cursor-pointer"
          >
            Expandir Mixdown
          </button>
        </div>

        <div className="case-well mt-2 px-2.5 py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums">
          <span>
            {liveRt.durationSeconds.toFixed(2)} s · {(liveRt.currentMeters ?? 0).toFixed(2)} m
          </span>
          <span>
            Pico {formatDbfs(rtPeakDb)} · RMS {formatDbfs(liveRt.rmsDbfs ?? -120)}{' '}
            {liveRt.hasClipping ? '· CLIP!' : ''}
          </span>
        </div>

        <p style={{ color: 'var(--case-ink-muted)' }} className="mt-1.5 text-[10.5px] leading-snug">
          Consola desbloqueada: mové faders, pan, EQ, AUX, retornos, FX, mute o grabá automatización en vivo.
        </p>

        <div className="mt-2 flex items-center gap-2">
          {!liveRt.recording ? (
            <button
              type="button"
              onClick={() => void handleStartRealtime(true)}
              className="case-drawn-btn-accent flex-1 px-2.5 py-1.5 text-xs font-bold cursor-pointer"
            >
              Grabar Mixdown + Play
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleStopRealtime()}
              style={{
                backgroundColor: 'var(--case-danger)',
                color: 'var(--case-danger-ink)',
                borderColor: 'var(--case-border)',
              }}
              className="flex-1 px-2.5 py-1.5 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
            >
              Detener y Guardar Versión
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mixdown-dialog-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-4xl p-4 sm:p-5 max-h-[92vh] overflow-y-auto"
      >
        {/* Header */}
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b"
        >
          <div>
            <h2 id="mixdown-dialog-title" className="text-base font-display font-bold">
              Estudio de Mixdown, Versiones A/B y Exportación ({hardwareConfig.identity.shortName})
            </h2>
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
              Master interno {activeRateInfo.shortLabel} ({activeRateInfo.modeLabel}) / float32 · Almacenamiento canónico 24-bit PCM · Cinta física protegida (no destructivo)
            </p>
          </div>
          <div className="flex items-center gap-2">
            {mode === 'realtime' && (
              <button
                type="button"
                data-testid="minimize-realtime-mixdown-btn"
                onClick={() => setMinimizedLiveBar(true)}
                className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
                title="Minimiza esta ventana en una barra flotante para mover faders, EQ, AUX y FX en tiempo real"
              >
                Mezclar en Vivo (Minimizar)
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>

        {/* Main Navigation Tabs */}
        <div className="mt-3 case-well grid grid-cols-2 sm:grid-cols-4 gap-1 p-1">
          {(
            [
              { id: 'capture', label: `Captura ${liveRt.recording ? '●' : ''}` },
              { id: 'versions', label: `Versiones y A/B (${versions.length})` },
              { id: 'export', label: 'Exportar y Destino' },
              { id: 'external', label: `Soporte Externo (${savedSupports.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`mixdown-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              style={
                activeTab === tab.id
                  ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                  : { color: 'var(--case-well-muted)' }
              }
              className="px-2.5 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer"
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* ============================================================
            TAB 1: CAPTURA (OFFLINE / TIEMPO REAL)
           ============================================================ */}
        {activeTab === 'capture' && (
          <div className="mt-3 flex flex-col gap-3">
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs leading-relaxed">
              Grabá o renderizá la salida estéreo del {hardwareConfig.identity.shortName} (cinta + {nrLabel} + mixer + EQ + envíos/retornos + FX + master
              {automationEnabled && automationActiveCount > 0
                ? ` + ${automationActiveCount} pistas de automatización`
                : ''}
              ) sin alterar las pistas originales.
            </p>

            {/* Offline vs Realtime Switch */}
            {onStartRealtimeMixdown && onStopRealtimeMixdown && (
              <div className="case-well grid grid-cols-2 gap-1 p-1">
                <button
                  type="button"
                  data-testid="mixdown-mode-offline-btn"
                  onClick={() => setMode('offline')}
                  style={
                    mode === 'offline'
                      ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                      : { color: 'var(--case-well-muted)' }
                  }
                  className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer"
                >
                  Mixdown Offline (Determinístico)
                </button>
                <button
                  type="button"
                  data-testid="mixdown-mode-realtime-btn"
                  onClick={() => setMode('realtime')}
                  style={
                    mode === 'realtime'
                      ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                      : { color: 'var(--case-well-muted)' }
                  }
                  className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer"
                >
                  Mixdown Tiempo Real {liveRt.recording ? '●' : ''}
                </button>
              </div>
            )}

            <div className="case-panel p-3 flex flex-col gap-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="text-xs font-mono">
                  Nombre de la versión (Mix A, B, C...)
                  <input
                    type="text"
                    data-testid="mixdown-version-name-input"
                    value={mixNameInput}
                    onChange={(e) => setMixNameInput(e.target.value)}
                    placeholder={`Mix ${String.fromCharCode(64 + Math.min(26, nextVersionNumber))} (v${nextVersionNumber})`}
                    className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="text-xs font-mono">
                  Dispositivo / Soporte registrado
                  <input
                    type="text"
                    value={deviceUsed}
                    onChange={(e) => setDeviceUsed(e.target.value)}
                    className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                  />
                </label>
              </div>

              <label className="text-xs font-mono">
                Notas de mezcla (opcional)
                <input
                  type="text"
                  value={mixNotesInput}
                  onChange={(e) => setMixNotesInput(e.target.value)}
                  placeholder="Ej.: Más reverb en voz, guitarra +1.5 dB, fade-out largo"
                  className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                />
              </label>

              {mode === 'offline' ? (
                <div className="flex flex-col gap-2.5 mt-1">
                  {readiness && (
                    <div className="case-panel-soft p-2.5 flex flex-col gap-1.5 text-[11px] font-mono">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold">
                          Estado de paridad offline (128 muestras / mismo DSP)
                        </span>
                        <span>
                          Cola FX estimada:{' '}
                          {readiness.activeTailSecondsEstimate > 0
                            ? `${readiness.activeTailSecondsEstimate.toFixed(1)} s`
                            : 'Sin colas largas'}
                        </span>
                      </div>

                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeEffectTails}
                          onChange={(e) => setIncludeEffectTails(e.target.checked)}
                        />
                        <span>Conservar colas de reverb y delay tras finalizar la cinta</span>
                      </label>

                      {readiness.externalLiveWarnings.length > 0 && (
                        <div
                          data-testid="offline-external-warnings"
                          style={{
                            borderColor: 'var(--case-danger)',
                            color: 'var(--case-danger)',
                          }}
                          className="mt-1 p-2 border rounded-[3px] flex flex-col gap-1"
                        >
                          <div className="font-bold">
                            Advertencia: entradas externas en vivo detectadas
                          </div>
                          {readiness.externalLiveWarnings.map((w, i) => (
                            <div key={i}>• {w}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="export-offline-mixdown-btn"
                      disabled={isRenderingOffline}
                      onClick={() => void handleExportOffline()}
                      className="case-drawn-btn-accent px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {isRenderingOffline
                        ? `Renderizando (${Math.round((offlineProgress?.fraction ?? 0) * 100)}%)...`
                        : 'Exportar Mixdown Offline'}
                    </button>
                    {isRenderingOffline && (
                      <button
                        type="button"
                        data-testid="cancel-offline-mixdown-btn"
                        onClick={handleCancelOfflineRender}
                        style={{
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }}
                        className="px-3 py-2 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                      >
                        Cancelar Render
                      </button>
                    )}
                    {lastDownloadUrl && (
                      <a
                        href={lastDownloadUrl}
                        download={sanitizeMixdownFilename(
                          selectedMaster?.name || hardwareConfig.identity.machineId,
                          'wav'
                        )}
                        style={{
                          backgroundColor: 'var(--case-ok)',
                          color: 'var(--case-ok-ink)',
                          borderColor: 'var(--case-border)',
                        }}
                        className="px-3 py-2 text-xs font-mono font-semibold border-[1.5px] rounded-[3px]"
                      >
                        Descargar WAV Master 24/48
                      </a>
                    )}
                    {selectedMaster && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('export')}
                        className="case-drawn-btn px-3 py-2 text-xs font-mono cursor-pointer"
                      >
                        Exportar WAV / FLAC / MP3...
                      </button>
                    )}
                  </div>
                  {isRenderingOffline && offlineProgress && (
                    <div
                      data-testid="offline-mixdown-progress"
                      className="case-well px-3 py-2 flex flex-col gap-1 text-[11px] font-mono tabular-nums"
                    >
                      <div className="flex items-center justify-between">
                        <span>
                          Fase:{' '}
                          {offlineProgress.phase === 'render'
                            ? 'Procesamiento DSP de pista'
                            : offlineProgress.phase === 'tail'
                            ? 'Preservando colas FX (Reverb / Delay)'
                            : 'Codificando Master 48kHz / 24-bit'}
                        </span>
                        <span>{Math.round(offlineProgress.fraction * 100)}%</span>
                      </div>
                      <div
                        className="w-full h-1.5 rounded-[2px] overflow-hidden"
                        style={{ backgroundColor: 'var(--case-border-muted)' }}
                      >
                        <div
                          className="h-full transition-all duration-100"
                          style={{
                            width: `${Math.round(offlineProgress.fraction * 100)}%`,
                            backgroundColor: 'var(--case-accent)',
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-2.5 mt-1">
                  <div className="case-well px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                    <span
                      style={{ color: liveRt.recording ? 'var(--case-danger)' : 'var(--case-well-muted)' }}
                      className="font-bold"
                    >
                      {liveRt.recording ? '● CAPTURANDO SALIDA ESTÉREO EN VIVO' : 'EN ESPERA DE CAPTURA'}
                    </span>
                    <span data-testid="realtime-mixdown-timer" className="font-bold">
                      {liveRt.durationSeconds.toFixed(2)} s · {liveRt.sampleCount} muestras ·{' '}
                      {(liveRt.startMeters ?? 0).toFixed(2)}m → {(liveRt.currentMeters ?? 0).toFixed(2)}m
                    </span>
                    <span
                      data-testid="realtime-mixdown-meters"
                      style={{
                        color: liveRt.hasClipping ? 'var(--case-danger)' : 'var(--case-well-muted)',
                      }}
                    >
                      {liveRt.peakLinear && liveRt.peakLinear > 1e-6
                        ? `Pico ${(20 * Math.log10(liveRt.peakLinear)).toFixed(1)} dBFS`
                        : 'Pico -∞ dBFS'}{' '}
                      · RMS {formatDbfs(liveRt.rmsDbfs ?? -120)}
                      {liveRt.hasClipping ? ' · CLIP DETECTADO' : ' · Sin clip'}
                    </span>
                  </div>

                  <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
                    Podés usar <strong>Mezclar en Vivo (Minimizar)</strong> para ocultar este modal y ajustar faders, panorama, EQ, envíos AUX, retornos, parámetros FX, Mute, fades y automatización mientras grabás.
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    {!liveRt.recording ? (
                      <>
                        <button
                          type="button"
                          data-testid="start-realtime-mixdown-play-btn"
                          onClick={() => void handleStartRealtime(true)}
                          className="case-drawn-btn-accent px-3 py-1.5 text-xs font-bold cursor-pointer"
                        >
                          Grabar Mixdown + Play
                        </button>
                        <button
                          type="button"
                          data-testid="arm-realtime-mixdown-btn"
                          onClick={() => void handleStartRealtime(false)}
                          className="case-drawn-btn px-3 py-1.5 text-xs font-mono font-semibold cursor-pointer"
                        >
                          Solo Armar Captura
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          data-testid="stop-realtime-mixdown-btn"
                          onClick={() => void handleStopRealtime()}
                          style={{
                            backgroundColor: 'var(--case-danger)',
                            color: 'var(--case-danger-ink)',
                            borderColor: 'var(--case-border)',
                          }}
                          className="px-3 py-1.5 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                        >
                          Detener y Finalizar WAV
                        </button>
                        <button
                          type="button"
                          onClick={() => setMinimizedLiveBar(true)}
                          className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                        >
                          Minimizar para Mezclar en Vivo
                        </button>
                      </>
                    )}

                    {lastDownloadUrl && (
                      <a
                        href={lastDownloadUrl}
                        download={sanitizeMixdownFilename(
                          selectedMaster?.name || `${hardwareConfig.identity.machineId}-mixdown-realtime`,
                          'wav'
                        )}
                        style={{
                          backgroundColor: 'var(--case-ok)',
                          color: 'var(--case-ok-ink)',
                          borderColor: 'var(--case-border)',
                        }}
                        className="px-3 py-1.5 text-xs font-mono font-semibold border-[1.5px] rounded-[3px]"
                      >
                        Descargar WAV Master 24/48
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ============================================================
            TAB 2: VERSIONES Y COMPARADOR A/B/C/D CON LEVEL MATCH
           ============================================================ */}
        {activeTab === 'versions' && (
          <div className="mt-3 flex flex-col gap-3">
            {/* A/B Audition Deck */}
            <div className="case-panel p-3 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-display font-bold">
                    Comparador A / B / C / D (Cambio en vivo alineado en tiempo)
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
                    Alterná entre versiones sin modificar la cinta original. Compensación LUFS activa para evitar sesgo de volumen.
                  </div>
                </div>
                <label className="flex items-center gap-1.5 text-xs font-mono cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="ab-level-match-checkbox"
                    checked={abLevelMatch}
                    onChange={(e) => setAbLevelMatch(e.target.checked)}
                  />
                  <span className="font-bold">Igualar Nivel (LUFS)</span>
                </label>
              </div>

              {versions.length === 0 ? (
                <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs py-1">
                  Todavía no hay versiones guardadas para este proyecto. Capturá un mixdown Offline o en Tiempo Real desde la pestaña Captura.
                </p>
              ) : (
                <>
                  <div className="case-well px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        data-testid="ab-play-pause-btn"
                        onClick={() => {
                          if (abPlaying) {
                            stopAbPlayback(true);
                          } else if (abActiveVersion) {
                            void startAbPlaybackAt(abActiveVersion, abOffsetSeconds);
                          }
                        }}
                        className="case-drawn-btn-accent px-3 py-1 text-xs font-bold cursor-pointer"
                      >
                        {abPlaying ? 'Pausar' : 'Reproducir A/B'}
                      </button>
                      <button
                        type="button"
                        onClick={() => stopAbPlayback(false)}
                        className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
                      >
                        Stop
                      </button>
                      <span className="font-bold">
                        {abActiveVersion ? abActiveVersion.name : '—'}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <span>
                        {formatMixdownDuration(abOffsetSeconds)} /{' '}
                        {formatMixdownDuration(abActiveVersion?.durationSeconds ?? 0)}
                      </span>
                      <span
                        data-testid="ab-gain-compensation-badge"
                        className="px-1.5 py-0.5 rounded-[2px] font-bold"
                        style={{
                          backgroundColor: 'var(--case-accent)',
                          color: 'var(--case-accent-ink)',
                        }}
                      >
                        Comp: {currentAbGainDb >= 0 ? '+' : ''}
                        {currentAbGainDb.toFixed(1)} dB
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0.1, abActiveVersion?.durationSeconds ?? 1)}
                      step={0.05}
                      value={abOffsetSeconds}
                      onChange={(e) => {
                        const nextPos = Number(e.target.value);
                        setAbOffsetSeconds(nextPos);
                        if (abPlaying && abActiveVersion) {
                          void startAbPlaybackAt(abActiveVersion, nextPos);
                        }
                      }}
                      className="flex-1 min-w-[160px]"
                    />
                    <label className="text-[11px] font-mono flex items-center gap-1.5">
                      <span>Referencia LUFS:</span>
                      <select
                        value={referenceVersion?.id ?? ''}
                        onChange={(e) => setReferenceVersionId(e.target.value)}
                        className="case-select px-2 py-1 text-xs"
                      >
                        {versions.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name} ({formatLufs(v.metrics.integratedLufs)})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* Explicit Versión A vs Versión B Quick Switch & Metrics Delta */}
                  <div
                    data-testid="ab-slots-bar"
                    className="case-panel-soft p-2.5 flex flex-col gap-2 text-[11px] font-mono tabular-nums"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="ab-listen-a-btn"
                          disabled={!versionA}
                          onClick={() => versionA && void handleSwitchAbVersion(versionA)}
                          className={
                            versionA && abActiveVersion?.id === versionA.id
                              ? 'case-drawn-btn-accent px-2.5 py-1 text-[11px] font-bold cursor-pointer'
                              : 'case-drawn-btn px-2.5 py-1 text-[11px] cursor-pointer'
                          }
                        >
                          A: {versionA ? versionA.name : 'Sin asignar'}
                        </button>
                        <button
                          type="button"
                          data-testid="ab-toggle-slot-btn"
                          disabled={!versionA || !versionB || versionA.id === versionB.id}
                          onClick={() => void handleToggleSlotAB()}
                          className="case-drawn-btn px-2.5 py-1 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          Alternar A ↔ B
                        </button>
                        <button
                          type="button"
                          data-testid="ab-listen-b-btn"
                          disabled={!versionB}
                          onClick={() => versionB && void handleSwitchAbVersion(versionB)}
                          className={
                            versionB && abActiveVersion?.id === versionB.id
                              ? 'case-drawn-btn-accent px-2.5 py-1 text-[11px] font-bold cursor-pointer'
                              : 'case-drawn-btn px-2.5 py-1 text-[11px] cursor-pointer'
                          }
                        >
                          B: {versionB ? versionB.name : 'Sin asignar'}
                        </button>
                      </div>

                      {originalSessionBackup && onRestoreSessionMixSnapshot && (
                        <button
                          type="button"
                          data-testid="restore-original-session-btn"
                          onClick={handleRestoreOriginalSession}
                          className="case-drawn-btn px-2.5 py-1 text-[11px] font-bold cursor-pointer"
                          title="Restaura el estado original de consola y ruteo previo a cargar versiones A/B"
                        >
                          Restaurar Sesión Original
                        </button>
                      )}
                    </div>

                    {versionA && versionB && versionA.id !== versionB.id && (
                      <div style={{ color: 'var(--case-ink-muted)' }} className="flex flex-wrap gap-3">
                        <span>
                          Δ Pico (B-A):{' '}
                          {(versionB.metrics.peakDbfs - versionA.metrics.peakDbfs >= 0 ? '+' : '')}
                          {(versionB.metrics.peakDbfs - versionA.metrics.peakDbfs).toFixed(2)} dB
                        </span>
                        <span>
                          Δ RMS (B-A):{' '}
                          {(versionB.metrics.rmsDbfs - versionA.metrics.rmsDbfs >= 0 ? '+' : '')}
                          {(versionB.metrics.rmsDbfs - versionA.metrics.rmsDbfs).toFixed(2)} dB
                        </span>
                        <span>
                          Δ LUFS (B-A):{' '}
                          {(versionB.metrics.integratedLufs - versionA.metrics.integratedLufs >= 0 ? '+' : '')}
                          {(versionB.metrics.integratedLufs - versionA.metrics.integratedLufs).toFixed(2)} LU
                        </span>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Saved Mixdown Versions List */}
            {versions.length > 0 && (
              <div className="flex flex-col gap-2">
                {versions.map((ver) => {
                  const isActiveAb = abActiveVersion?.id === ver.id;
                  const isRef = referenceVersion?.id === ver.id;
                  const isSlotA = versionA?.id === ver.id;
                  const isSlotB = versionB?.id === ver.id;
                  const diffDb = computeLevelMatchGainDb(
                    ver.metrics.integratedLufs,
                    (referenceVersion ?? ver).metrics.integratedLufs
                  );
                  return (
                    <div
                      key={ver.id}
                      data-testid={`mixdown-version-card-${ver.id}`}
                      style={
                        isActiveAb
                          ? { borderColor: 'var(--case-accent)', borderWidth: '2px' }
                          : undefined
                      }
                      className="case-panel p-3 flex flex-col gap-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-display font-bold">{ver.name}</span>
                            <span
                              style={{
                                backgroundColor: 'var(--case-well-bg)',
                                color: 'var(--case-well-ink)',
                              }}
                              className="px-1.5 py-0.5 text-[10px] font-mono rounded-[2px]"
                            >
                              {ver.captureMode === 'realtime' ? 'TIEMPO REAL' : 'OFFLINE'}
                            </span>
                            {isSlotA && (
                              <span
                                style={{
                                  backgroundColor: 'var(--case-accent)',
                                  color: 'var(--case-accent-ink)',
                                }}
                                className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded-[2px]"
                              >
                                VERSIÓN A
                              </span>
                            )}
                            {isSlotB && (
                              <span
                                style={{
                                  backgroundColor: 'var(--case-accent)',
                                  color: 'var(--case-accent-ink)',
                                }}
                                className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded-[2px]"
                              >
                                VERSIÓN B
                              </span>
                            )}
                            {isRef && (
                              <span
                                style={{
                                  backgroundColor: 'var(--case-ok)',
                                  color: 'var(--case-ok-ink)',
                                }}
                                className="px-1.5 py-0.5 text-[10px] font-mono rounded-[2px]"
                              >
                                REF LUFS
                              </span>
                            )}
                            {ver.metrics.hasClipping && (
                              <span
                                style={{
                                  backgroundColor: 'var(--case-danger)',
                                  color: 'var(--case-danger-ink)',
                                }}
                                className="px-1.5 py-0.5 text-[10px] font-mono rounded-[2px]"
                              >
                                CLIP ({ver.metrics.clippedSamples})
                              </span>
                            )}
                          </div>
                          {ver.notes && (
                            <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] mt-0.5">
                              {ver.notes}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleAssignAbSlot('A', ver)}
                            className="case-drawn-btn px-2 py-1 text-[10.5px] font-mono cursor-pointer"
                            title="Asignar esta mezcla como Versión A"
                          >
                            Fijar A
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleAssignAbSlot('B', ver)}
                            className="case-drawn-btn px-2 py-1 text-[10.5px] font-mono cursor-pointer"
                            title="Asignar esta mezcla como Versión B"
                          >
                            Fijar B
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSwitchAbVersion(ver)}
                            className={
                              isActiveAb
                                ? 'case-drawn-btn-accent px-2.5 py-1 text-[11px] font-bold cursor-pointer'
                                : 'case-drawn-btn px-2.5 py-1 text-[11px] font-mono cursor-pointer'
                            }
                          >
                            {isActiveAb && abPlaying ? 'Escuchando' : 'Audicionar'}
                          </button>
                          {onApplyMixdownVersion && (
                            <button
                              type="button"
                              onClick={() => handleApplyVersionToConsole(ver)}
                              className="case-drawn-btn px-2.5 py-1 text-[11px] font-mono cursor-pointer"
                              title="Restaura faders, panes, EQ, FX, ruteo y automatización de esta versión sin tocar las pistas de cinta"
                            >
                              Cargar Mezcla y Auto
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedMasterId(ver.id);
                              setActiveTab('export');
                            }}
                            className="case-drawn-btn px-2.5 py-1 text-[11px] font-mono cursor-pointer"
                          >
                            Exportar...
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteVersion(ver)}
                            className="case-drawn-btn px-2 py-1 text-[11px] font-mono cursor-pointer"
                            title="Eliminar únicamente esta versión guardada"
                          >
                            Eliminar
                          </button>
                        </div>
                      </div>

                      <div
                        style={{ color: 'var(--case-ink-muted)' }}
                        className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px] font-mono tabular-nums"
                      >
                        <div>
                          Duración: {ver.durationSeconds.toFixed(2)} s · {ver.sampleRate / 1000} kHz / {ver.bitDepth}-bit
                        </div>
                        <div>
                          Tramo: {ver.startMeters.toFixed(2)}m → {ver.endMeters.toFixed(2)}m
                          {ver.tailSecondsAdded && ver.tailSecondsAdded > 0.05
                            ? ` (+${ver.tailSecondsAdded.toFixed(1)}s cola)`
                            : ''}
                        </div>
                        <div>
                          Pico: {formatDbfs(ver.metrics.peakDbfs)} · RMS: {formatDbfs(ver.metrics.rmsDbfs)}
                        </div>
                        <div>
                          {formatLufs(ver.metrics.integratedLufs)} (Match: {diffDb >= 0 ? '+' : ''}
                          {diffDb.toFixed(1)} dB) · {ver.exports.length} exp.
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            TAB 3: EXPORTACIÓN Y ALMACENAMIENTO (17.1 - 17.6)
           ============================================================ */}
        {activeTab === 'export' && (
          <div className="mt-3 flex flex-col gap-3">
            {versions.length === 0 ? (
              <div className="case-panel p-4 text-xs">
                Todavía no hay una versión Master generada para exportar. Creá una en la pestaña{' '}
                <strong>Captura</strong> (Offline o Tiempo Real) y luego podés exportarla en WAV, FLAC y MP3 sin volver a renderizar el DSP.
              </div>
            ) : (
              <>
                {/* Source Master Selection */}
                <div className="case-panel p-3 flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-mono flex-1 min-w-[220px]">
                    Versión Master origen ({masterRateInfo.shortLabel} float32 sin pérdida)
                    <select
                      value={selectedMaster?.id ?? ''}
                      onChange={(e) => setSelectedMasterId(e.target.value)}
                      className="case-select mt-1 w-full px-2.5 py-1.5 text-xs"
                    >
                      {versions.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} — {v.durationSeconds.toFixed(2)}s · {formatLufs(v.metrics.integratedLufs)} ·{' '}
                          {v.captureMode === 'realtime' ? 'Tiempo Real' : 'Offline'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
                    Los formatos comprimidos codifican directo desde este Master sin modificar la cinta.
                  </div>
                </div>

                {/* 17.1 Storage Location & File Management */}
                <div className="case-panel p-3 flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-display font-bold">
                      17.1 Ubicación, Carpeta y Nombre de Archivo
                    </span>
                    <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10.5px] font-mono">
                      {isFileSystemDirectoryPickerSupported()
                        ? 'Selector OS disponible'
                        : 'Modo navegador (descarga controlada)'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <label className="text-xs font-mono">
                      Nombre del archivo
                      <input
                        type="text"
                        data-testid="mixdown-export-filename-input"
                        value={filenameInput}
                        onChange={(e) => setFilenameInput(e.target.value)}
                        className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                      />
                    </label>
                    <label className="text-xs font-mono">
                      Subcarpeta (ej.: proyecto/mezclas)
                      <input
                        type="text"
                        data-testid="mixdown-export-subfolder-input"
                        value={subfolderInput}
                        onChange={(e) => setSubfolderInput(e.target.value)}
                        placeholder="opcional"
                        className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                      />
                    </label>
                    <div className="text-xs font-mono flex flex-col justify-end">
                      <span style={{ color: 'var(--case-ink-muted)' }} className="mb-1">
                        Carpeta actual: <strong>{storagePrefs.lastFolderLabel}</strong>
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handlePickDirectory()}
                          className="case-drawn-btn px-2.5 py-1.5 text-[11px] font-mono cursor-pointer"
                        >
                          Elegir Carpeta OS
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleResetToDefaultFolder()}
                          className="case-drawn-btn px-2 py-1.5 text-[11px] font-mono cursor-pointer"
                        >
                          Usar Predet.
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
                    <label className="text-[11px] font-mono">
                      Ubicación predeterminada de C.A.S.E.
                      <div className="flex gap-1.5 mt-1">
                        <input
                          type="text"
                          value={defaultFolderDraft}
                          onChange={(e) => setDefaultFolderDraft(e.target.value)}
                          className="case-input flex-1 px-2 py-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveDefaultFolder()}
                          className="case-drawn-btn px-2.5 py-1 text-[11px] font-mono cursor-pointer"
                        >
                          Guardar Predet.
                        </button>
                      </div>
                    </label>

                    <div className="case-well px-2.5 py-1.5 text-[11px] font-mono">
                      <div style={{ color: 'var(--case-well-muted)' }}>Ruta de destino previa:</div>
                      <div data-testid="mixdown-destination-preview" className="font-bold truncate">
                        {destinationPreview}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 17.2 & 17.3 Format, Sample Rate, Bit Depth & Quality */}
                <div className="case-panel p-3 flex flex-col gap-2.5">
                  <div className="text-xs font-display font-bold">
                    17.2 – 17.3 Formato, Frecuencia de Muestreo, Resolución y Dithering
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <label className="text-xs font-mono">
                      Formato
                      <select
                        data-testid="mixdown-export-format-select"
                        value={exportConfig.format}
                        onChange={(e) =>
                          setExportConfig((prev) => ({
                            ...prev,
                            format: e.target.value as MixdownFormat,
                          }))
                        }
                        className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                      >
                        <option value="wav">WAV (PCM sin compresión)</option>
                        <option value="flac">FLAC (Sin pérdida)</option>
                        <option value="mp3">MP3 (Comprimido)</option>
                      </select>
                    </label>

                    <label className="text-xs font-mono">
                      Sample Rate
                      <select
                        data-testid="mixdown-export-samplerate-select"
                        value={exportConfig.sampleRate}
                        onChange={(e) =>
                          setExportConfig((prev) => ({
                            ...prev,
                            sampleRate: Number(e.target.value) as MixdownSampleRate,
                          }))
                        }
                        className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                      >
                        <option value={44100}>
                          44.1 kHz — PERFORMANCE{masterRate === 44100 ? ' (Master sesión)' : ''}
                        </option>
                        <option value={48000}>
                          48 kHz — REFERENCE{masterRate === 48000 ? ' (Master sesión)' : ''}
                        </option>
                      </select>
                    </label>

                    {exportConfig.format === 'wav' && (
                      <label className="text-xs font-mono">
                        Profundidad de bits
                        <select
                          value={exportConfig.wavBitDepth}
                          onChange={(e) =>
                            setExportConfig((prev) => ({
                              ...prev,
                              wavBitDepth: Number(e.target.value) as SupportedWavBitDepth,
                            }))
                          }
                          className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                        >
                          <option value={16}>16-bit PCM</option>
                          <option value={24}>24-bit PCM (Estándar)</option>
                          <option value={32}>32-bit float</option>
                        </select>
                      </label>
                    )}

                    {exportConfig.format === 'flac' && (
                      <>
                        <label className="text-xs font-mono">
                          Profundidad FLAC
                          <select
                            value={exportConfig.flacBitDepth}
                            onChange={(e) =>
                              setExportConfig((prev) => ({
                                ...prev,
                                flacBitDepth: Number(e.target.value) as SupportedFlacBitDepth,
                              }))
                            }
                            className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                          >
                            <option value={16}>16-bit FLAC</option>
                            <option value={24}>24-bit FLAC</option>
                          </select>
                        </label>
                        <label className="text-xs font-mono">
                          Compresión ({exportConfig.flacCompressionLevel})
                          <input
                            type="range"
                            min={0}
                            max={8}
                            step={1}
                            value={exportConfig.flacCompressionLevel}
                            onChange={(e) =>
                              setExportConfig((prev) => ({
                                ...prev,
                                flacCompressionLevel: Number(e.target.value),
                              }))
                            }
                            className="mt-2 w-full"
                          />
                        </label>
                      </>
                    )}

                    {exportConfig.format === 'mp3' && (
                      <>
                        <label className="text-xs font-mono">
                          Modo MP3
                          <select
                            value={exportConfig.mp3Mode}
                            onChange={(e) =>
                              setExportConfig((prev) => ({
                                ...prev,
                                mp3Mode: e.target.value as SupportedMp3Mode,
                              }))
                            }
                            className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                          >
                            <option value="cbr">CBR (Bitrate fijo)</option>
                            <option value="vbr">VBR (Calidad variable)</option>
                          </select>
                        </label>
                        {exportConfig.mp3Mode === 'cbr' ? (
                          <label className="text-xs font-mono">
                            Bitrate CBR
                            <select
                              value={exportConfig.mp3BitrateKbps}
                              onChange={(e) =>
                                setExportConfig((prev) => ({
                                  ...prev,
                                  mp3BitrateKbps: Number(e.target.value) as SupportedMp3Bitrate,
                                }))
                              }
                              className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                            >
                              {[128, 160, 192, 224, 256, 320].map((br) => (
                                <option key={br} value={br}>
                                  {br} kbps
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : (
                          <label className="text-xs font-mono">
                            Calidad VBR (V{exportConfig.mp3VbrQuality})
                            <select
                              value={exportConfig.mp3VbrQuality}
                              onChange={(e) =>
                                setExportConfig((prev) => ({
                                  ...prev,
                                  mp3VbrQuality: Number(e.target.value),
                                }))
                              }
                              className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                            >
                              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((q) => (
                                <option key={q} value={q}>
                                  V{q} {q === 0 ? '(Máxima)' : q === 9 ? '(Menor)' : ''}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={exportConfig.dither}
                        disabled={
                          exportConfig.format === 'mp3' ||
                          (exportConfig.format === 'wav' && exportConfig.wavBitDepth === 32) ||
                          (exportConfig.format === 'flac' && exportConfig.flacBitDepth === 24)
                        }
                        onChange={(e) =>
                          setExportConfig((prev) => ({ ...prev, dither: e.target.checked }))
                        }
                      />
                      <span>
                        Dithering TPDF (
                        {shouldApplyDitherForConfig(exportConfig)
                          ? 'activo para cuantización PCM'
                          : 'omitido automáticamente en 32f / FLAC 24 / MP3'}
                        )
                      </span>
                    </label>
                    {effectiveSampleRate !== masterRate && (
                      <span style={{ color: 'var(--case-ink-muted)' }}>
                        Resampling sinc anti-aliasing: {masterRateInfo.shortLabel} →{' '}
                        {effectiveSampleRate === 44100 ? '44.1 kHz' : '48 kHz'}
                      </span>
                    )}
                  </div>
                </div>

                {/* 17.5 Metadata Editor */}
                <div className="case-panel p-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-display font-bold">
                      17.5 Metadatos Embebidos (BWF bext/iXML/INFO · FLAC Vorbis · MP3 ID3v2)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowMetadataEditor((v) => !v)}
                      className="case-drawn-btn px-2 py-0.5 text-[10.5px] font-mono cursor-pointer"
                    >
                      {showMetadataEditor ? 'Ocultar' : 'Editar Metadatos'}
                    </button>
                  </div>

                  {showMetadataEditor && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <label className="text-[11px] font-mono">
                        Proyecto
                        <input
                          type="text"
                          value={exportConfig.metadata.projectName}
                          onChange={(e) =>
                            setExportConfig((prev) => ({
                              ...prev,
                              metadata: { ...prev.metadata, projectName: e.target.value },
                            }))
                          }
                          className="case-input mt-1 w-full px-2 py-1 text-xs"
                        />
                      </label>
                      <label className="text-[11px] font-mono">
                        Nombre de Mezcla
                        <input
                          type="text"
                          value={exportConfig.metadata.mixName}
                          onChange={(e) =>
                            setExportConfig((prev) => ({
                              ...prev,
                              metadata: { ...prev.metadata, mixName: e.target.value },
                            }))
                          }
                          className="case-input mt-1 w-full px-2 py-1 text-xs"
                        />
                      </label>
                      <label className="text-[11px] font-mono">
                        Artista
                        <input
                          type="text"
                          value={exportConfig.metadata.artist}
                          onChange={(e) =>
                            setExportConfig((prev) => ({
                              ...prev,
                              metadata: { ...prev.metadata, artist: e.target.value },
                            }))
                          }
                          className="case-input mt-1 w-full px-2 py-1 text-xs"
                        />
                      </label>
                      <label className="text-[11px] font-mono">
                        Álbum / Cassette
                        <input
                          type="text"
                          value={exportConfig.metadata.album}
                          onChange={(e) =>
                            setExportConfig((prev) => ({
                              ...prev,
                              metadata: { ...prev.metadata, album: e.target.value },
                            }))
                          }
                          className="case-input mt-1 w-full px-2 py-1 text-xs"
                        />
                      </label>
                      <label className="text-[11px] font-mono">
                        Versión #
                        <input
                          type="number"
                          min={1}
                          value={exportConfig.metadata.versionNumber}
                          onChange={(e) =>
                            setExportConfig((prev) => ({
                              ...prev,
                              metadata: {
                                ...prev.metadata,
                                versionNumber: Math.max(1, Number(e.target.value) || 1),
                              },
                            }))
                          }
                          className="case-input mt-1 w-full px-2 py-1 text-xs"
                        />
                      </label>
                      <label className="text-[11px] font-mono">
                        Comentarios
                        <input
                          type="text"
                          value={exportConfig.metadata.comments}
                          onChange={(e) =>
                            setExportConfig((prev) => ({
                              ...prev,
                              metadata: { ...prev.metadata, comments: e.target.value },
                            }))
                          }
                          className="case-input mt-1 w-full px-2 py-1 text-xs"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* Overwrite Warning */}
                {pendingOverwriteExport && (
                  <div
                    data-testid="mixdown-overwrite-confirm-box"
                    style={{ borderColor: 'var(--case-danger)' }}
                    className="case-panel p-3 border-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <span style={{ color: 'var(--case-danger)' }} className="text-xs font-mono font-bold">
                      Ya existe "{destinationPreview}". ¿Querés sobrescribirlo sin alterar el Master ni la cinta?
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void runSingleExport({
                            cfg: pendingOverwriteExport.config,
                            filenameBase: pendingOverwriteExport.filenameBase,
                            subfolder: pendingOverwriteExport.subfolder,
                            allowOverwrite: true,
                            useSaveFilePicker: pendingOverwriteExport.useSaveFilePicker,
                          })
                        }
                        style={{
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }}
                        className="px-3 py-1 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                      >
                        Confirmar Sobrescritura
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingOverwriteExport(null)}
                        className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}

                {/* Export Actions */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="mixdown-export-execute-btn"
                    disabled={isExporting}
                    onClick={() =>
                      void runSingleExport({
                        cfg: exportConfig,
                        filenameBase: filenameInput,
                        subfolder: subfolderInput,
                        allowOverwrite: false,
                      })
                    }
                    className="case-drawn-btn-accent px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isExporting
                      ? 'Codificando...'
                      : `Exportar ${exportConfig.format.toUpperCase()} (${effectiveSampleRate / 1000} kHz)`}
                  </button>

                  {isFileSystemSavePickerSupported() && !storagePrefs.directoryHandle && (
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() =>
                        void runSingleExport({
                          cfg: exportConfig,
                          filenameBase: filenameInput,
                          subfolder: subfolderInput,
                          allowOverwrite: false,
                          useSaveFilePicker: true,
                        })
                      }
                      className="case-drawn-btn px-3 py-2 text-xs font-mono cursor-pointer disabled:opacity-50"
                    >
                      Guardar como... (Selector OS)
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="mixdown-export-pack-btn"
                    disabled={isExporting}
                    onClick={() => void handleBatchExportPack()}
                    className="case-drawn-btn px-3 py-2 text-xs font-mono font-semibold cursor-pointer disabled:opacity-50"
                    title="Genera WAV 24-bit/48kHz + FLAC 24-bit + MP3 320 kbps desde este mismo Master"
                  >
                    Exportar Pack (WAV + FLAC + MP3 320)
                  </button>

                  {isExporting && (
                    <button
                      type="button"
                      data-testid="mixdown-export-cancel-btn"
                      onClick={handleCancelExport}
                      style={{
                        backgroundColor: 'var(--case-danger)',
                        color: 'var(--case-danger-ink)',
                        borderColor: 'var(--case-border)',
                      }}
                      className="px-3 py-2 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                    >
                      Cancelar Exportación ({Math.round(exportProgress * 100)}%)
                    </button>
                  )}
                </div>

                {isExporting && (
                  <div
                    data-testid="mixdown-export-progress"
                    className="case-well px-3 py-1.5 flex items-center gap-2 text-[11px] font-mono tabular-nums"
                  >
                    <span>Codificando archivo: {Math.round(exportProgress * 100)}%</span>
                    <div
                      className="flex-1 h-1.5 rounded-[2px] overflow-hidden"
                      style={{ backgroundColor: 'var(--case-border-muted)' }}
                    >
                      <div
                        className="h-full transition-all duration-100"
                        style={{
                          width: `${Math.round(exportProgress * 100)}%`,
                          backgroundColor: 'var(--case-accent)',
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* 17.6 Verification Receipt */}
                {lastReceipt && (
                  <div
                    data-testid="mixdown-export-receipt"
                    className="case-well p-3 flex flex-col gap-1.5 text-[11px] font-mono tabular-nums"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold">
                        17.6 Comprobante de Exportación —{' '}
                        {lastReceipt.status === 'ok' ? 'VERIFICADO OK' : 'ERROR EN EXPORTACIÓN'}
                      </span>
                      <span>{lastReceipt.exportedAtIso}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                      <div>Archivo: {lastReceipt.filename}</div>
                      <div className="truncate">Ruta: {lastReceipt.targetPath}</div>
                      <div>Tamaño: {formatFileSizeBytes(lastReceipt.fileSizeBytes)}</div>
                      <div>
                        Formato: {lastReceipt.format.toUpperCase()} · {lastReceipt.sampleRate / 1000} kHz
                        {lastReceipt.bitDepth ? ` · ${lastReceipt.bitDepth}-bit` : ''}
                        {lastReceipt.mp3Mode === 'cbr' && lastReceipt.mp3BitrateKbps
                          ? ` · CBR ${lastReceipt.mp3BitrateKbps} kbps`
                          : ''}
                        {lastReceipt.mp3Mode === 'vbr' && lastReceipt.mp3VbrQuality !== undefined
                          ? ` · VBR V${lastReceipt.mp3VbrQuality}`
                          : ''}
                      </div>
                      <div>
                        Duración: {lastReceipt.durationSeconds.toFixed(2)} s · Dither:{' '}
                        {lastReceipt.ditherApplied ? 'Sí (TPDF)' : 'No'}
                      </div>
                      <div>
                        Pico: {formatDbfs(lastReceipt.metrics.peakDbfs)} · RMS:{' '}
                        {formatDbfs(lastReceipt.metrics.rmsDbfs)} ·{' '}
                        {lastReceipt.metrics.hasClipping ? 'CLIPPING' : 'Sin clipping'}
                      </div>
                    </div>
                    {lastReceipt.status === 'error' && (
                      <div className="flex flex-wrap items-center justify-between gap-2 mt-1">
                        <span style={{ color: 'var(--case-danger)' }}>{lastReceipt.errorMessage}</span>
                        <button
                          type="button"
                          onClick={() =>
                            void runSingleExport({
                              cfg: exportConfig,
                              filenameBase: filenameInput,
                              subfolder: subfolderInput,
                              allowOverwrite: true,
                            })
                          }
                          className="case-drawn-btn px-2.5 py-1 text-[11px] cursor-pointer"
                        >
                          Reintentar
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ============================================================
            TAB 4: SOPORTE ESTÉREO EXTERNO (RE-IMPRESIÓN GENERACIÓN 2)
           ============================================================ */}
        {activeTab === 'external' && (
          <div className="mt-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-xs font-display font-bold">
                Soportes estéreos externos guardados
              </span>
              <label
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex items-center gap-1.5 text-[11px] font-mono"
              >
                <span>Destino al regrabar:</span>
                <select
                  value={targetPair}
                  onChange={(e) => setTargetPair(e.target.value as StereoTrackPair)}
                  className="case-select px-1.5 py-0.5 text-xs"
                >
                  <option value="1-2">Pistas 1 + 2</option>
                  <option value="3-4">Pistas 3 + 4</option>
                </select>
              </label>
            </div>

            {savedSupports.length === 0 ? (
              <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs py-2">
                Todavía no hay soportes estéreos externos guardados.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {savedSupports.map((sup) => (
                  <div
                    key={sup.id}
                    className="case-panel p-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <div className="text-xs font-semibold">{sup.title}</div>
                      <div
                        style={{ color: 'var(--case-ink-muted)' }}
                        className="text-[11px] font-mono tabular-nums"
                      >
                        {sup.deviceUsed} · {sup.durationSeconds.toFixed(1)} s
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleReimport(sup)}
                      className="case-drawn-btn-accent px-3 py-1.5 text-[11px] font-mono font-bold cursor-pointer"
                    >
                      Regrabar en {targetPair === '1-2' ? 'P1+P2' : 'P3+P4'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <p
            style={{ color: 'var(--case-danger)' }}
            className="case-panel mt-3 text-xs font-mono px-3 py-2 font-semibold"
          >
            {errorMsg}
          </p>
        )}

        {statusMsg && (
          <p
            style={{ color: 'var(--case-ok)' }}
            className="case-panel mt-3 text-xs font-mono px-3 py-2 font-semibold"
          >
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
};
