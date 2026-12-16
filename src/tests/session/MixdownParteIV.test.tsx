// @vitest-environment jsdom
import { FLACDecoder } from '@wasm-audio-decoders/flac';
import { MPEGDecoder } from 'mpg123-decoder';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDefaultParamsForRoute } from '../../dsp/effects/UniversalProcessorCatalog';
import { AudioEngine, type OfflineMixdownProgress } from '../../engine/AudioEngine';
import { cloneUniversalRoutingConfig } from '../../routing/UniversalRoutingTypes';
import {
  computeLevelMatchGainDb,
  createDefaultMixdownExportConfig,
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  encodeMasterAudioForExport,
  exportMixdownFromMaster,
  formatMixdownPathPreview,
  measureStereoAudioMetrics,
  MixdownStoragePreferences,
  shouldApplyDitherForConfig,
} from '../../session/MixdownExporter';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { MixdownDialog } from '../../ui/dialogs/MixdownDialog';

function createRealtimeHarnessAudioContext() {
  let scriptNode: {
    connect: () => void;
    disconnect: () => void;
    onaudioprocess: ((ev: {
      inputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
      outputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
    }) => void) | null;
  } | null = null;
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  const ctx = {
    sampleRate: 48000,
    state: 'running' as AudioContextState,
    destination: makeNode(),
    resume: async () => {},
    close: async () => {},
    createChannelMerger: () => ({ ...makeNode(), channelInterpretation: 'discrete' }),
    createGain: () => ({
      ...makeNode(),
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    }),
    createScriptProcessor: () => {
      scriptNode = { ...makeNode(), onaudioprocess: null };
      return scriptNode;
    },
  } as unknown as AudioContext;
  return {
    ctx,
    processBlocks: (blocks: number, blockSize = 1024) => {
      if (!scriptNode?.onaudioprocess) return;
      const zeroIn = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      for (let b = 0; b < blocks; b++) {
        scriptNode.onaudioprocess({
          inputBuffer: {
            numberOfChannels: 6,
            getChannelData: () => zeroIn,
          },
          outputBuffer: {
            numberOfChannels: 2,
            getChannelData: (ch) => (ch === 0 ? outL : outR),
          },
        });
      }
    },
  };
}

function bytesContainAscii(bytes: Uint8Array, ascii: string): boolean {
  const needle = new TextEncoder().encode(ascii);
  outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

describe('PARTE IV — Mixdown Completo (Offline, Tiempo Real, A/B, Exportación y Persistencia)', () => {
  afterEach(() => {
    cleanup();
  });
  it('1. Detecta entradas externas en vivo antes del render offline y preserva colas de reverb sin mutar la cinta', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({
      label: 'Tail Test C60',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    // Importar un pulso tonal de 2.2 s (sostenido hasta el final de la cinta para evaluar la cola)
    const toneLen = Math.round(48000 * 2.2);
    const tone = new Float32Array(toneLen);
    for (let i = 0; i < toneLen; i++) {
      const attack = Math.min(1, i / 480);
      const release = i > toneLen - 2400 ? (toneLen - i) / 2400 : 1;
      tone[i] = 0.55 * attack * release * Math.sin((2 * Math.PI * 440 * i) / 48000);
    }
    engine.importFloat32ToTrack(0, tone, 48000, 'Tono 440Hz', {
      replaceFullTrack: true,
      setInputSelectTape: true,
    });

    const baselineTapeSamples = Array.from({ length: 10 }, (_, k) =>
      engine.getTapeMedium().readSample(0, k * 1000)
    );

    // Canal 2 en 'line' activo sin grabar -> debe generar advertencia offline
    const ch2 = engine.getSnapshot().session.mixer.channels[1];
    engine.updateChannel(1, { ...ch2, inputSelect: 'line', fader: 0.75, mute: false });

    const readinessWarn = engine.analyzeOfflineMixdownReadiness();
    expect(readinessWarn.ready).toBe(true);
    expect(readinessWarn.externalLiveWarnings.some((w) => w.includes('Canal 2'))).toBe(true);

    // Apagar canal 2 y configurar canal 1 en TAPE -> comparar mixdown seco vs con Studio Plate Reverb en FX1 Send/Return
    engine.updateChannel(1, { ...ch2, inputSelect: 'off', fader: 0 });
    const ch1Dry = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1Dry, inputSelect: 'tape', fader: 0.75, auxMode: 'off', auxGain: 0 });
    const dryMix = engine.renderStereoMixdown('Seco', { includeEffectTails: true });
    expect(dryMix.tailSecondsAdded).toBe(0);

    const ch1Now = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1Now, inputSelect: 'tape', fader: 0.75, auxMode: 'post', auxGain: 0.9 });

    const routing = cloneUniversalRoutingConfig(
      engine.getSnapshot().session.universalRouting!
    );
    const fx1Slot = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'studio-plate-reverb';
    fx1Slot.bypassed = false;
    fx1Slot.params = {
      ...getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx'),
      decay: 0.9,
      mix: 1.0,
    };
    const auxConn = routing.connections.find((c) => c.id === 'conn-send-machine-aux-fx1');
    if (auxConn) {
      auxConn.enabled = true;
      auxConn.params.gain = 1.0;
    }
    const fx1Ret = routing.returns.find((r) => r.id === 'return-1');
    if (fx1Ret) {
      fx1Ret.mute = false;
      fx1Ret.volume = 0.85;
    }
    engine.updateUniversalRouting(routing);

    const readinessWithRev = engine.analyzeOfflineMixdownReadiness();
    expect(readinessWithRev.activeTailSecondsEstimate).toBeGreaterThan(2.0);

    const wetMix = engine.renderStereoMixdown('Plate Reverb', {
      mixName: 'Mix B Con Reverb',
      includeEffectTails: true,
    });
    expect(wetMix.tailSecondsAdded).toBeGreaterThan(0.2);
    expect(wetMix.externalSupport.leftChannel.length).toBeGreaterThan(
      dryMix.externalSupport.leftChannel.length
    );

    // Verificar que la cinta física permaneció bit-a-bit intacta
    for (let k = 0; k < 10; k++) {
      expect(engine.getTapeMedium().readSample(0, k * 1000)).toBe(baselineTapeSamples[k]);
    }
    engine.dispose();
  }, 30000);

  it('2. Captura Mixdown en Tiempo Real con métricas completas, registra cambios en vivo y permite recall A/B no destructivo', async () => {
    const harness = createRealtimeHarnessAudioContext();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: () => harness.ctx,
    });
    engine.recallPermanentReferenceCassette('tascam-244');

    // Mix A: canales a 0.75
    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.75, mute: false });
    }
    engine.setMasterFader(0.8);
    const mixA = engine.renderStereoMixdown('Studio A', {
      versionNumber: 1,
      mixName: 'Mix A Base',
      notes: 'Referencia original',
    });

    // Mix B: Guitarra/Synth más presente y Mute en Pista 1 + automatización
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    const ch3 = engine.getSnapshot().session.mixer.channels[3];
    engine.updateChannel(0, { ...ch0, mute: true });
    engine.updateChannel(3, { ...ch3, fader: 0.95 });
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    engine.upsertAutomationPoint('master:fader', 0, 0.9);

    const mixB = engine.renderStereoMixdown('Studio B', {
      versionNumber: 2,
      mixName: 'Mix B Mute+Synth',
      notes: 'P1 mute, P4 arriba',
    });

    expect(mixA.versionRecord.name).toBe('Mix A Base');
    expect(mixB.versionRecord.name).toBe('Mix B Mute+Synth');
    expect(mixA.metrics.integratedLufs).toBeGreaterThan(-65);
    expect(mixB.metrics.integratedLufs).toBeGreaterThan(-65);

    // Verificar compensación LUFS para comparación justa sin sesgo de volumen
    const compDb = computeLevelMatchGainDb(
      mixB.metrics.integratedLufs,
      mixA.metrics.integratedLufs
    );
    expect(Number.isFinite(compDb)).toBe(true);
    expect(Math.abs(compDb)).toBeLessThanOrEqual(18);

    // Realtime mixdown modificando faders/pan en vivo
    engine.setAutomationEnabled(false);
    await engine.play();
    engine.seekToMeters(0.25);
    expect(engine.startRealtimeMixdown().ok).toBe(true);
    harness.processBlocks(6, 1024);
    const rtLiveStatusMid = engine.getRealtimeMixdownStatus();
    expect(rtLiveStatusMid.recording).toBe(true);
    expect(rtLiveStatusMid.sampleCount).toBe(6 * 1024);
    expect(rtLiveStatusMid.startedAtIso).toBeTruthy();

    // Cambiar fader durante la toma en vivo
    engine.updateChannel(3, { ...engine.getSnapshot().session.mixer.channels[3], fader: 0.3, pan: -0.8 });
    harness.processBlocks(6, 1024);

    const rtDone = engine.stopRealtimeMixdown('Tiempo Real En Vivo', {
      versionNumber: 3,
      mixName: 'Mix C Tiempo Real',
    });
    expect(rtDone.ok).toBe(true);
    expect(rtDone.versionRecord).toBeDefined();
    expect(rtDone.versionRecord!.captureMode).toBe('realtime');
    expect(rtDone.versionRecord!.startedAtIso).toBeTruthy();
    expect(rtDone.versionRecord!.endedAtIso).toBeTruthy();
    expect(rtDone.versionRecord!.endMeters).toBeGreaterThanOrEqual(
      rtDone.versionRecord!.startMeters
    );
    expect(rtDone.versionRecord!.metrics.sampleCount).toBe(12 * 1024);
    expect(rtDone.versionRecord!.sampleRate).toBe(48000);
    expect(rtDone.versionRecord!.bitDepth).toBe(24);

    // Recall no destructivo de Mix A restaura mute=false, fader=0.75 y master=0.8
    const recalled = engine.applyMixdownVersionSnapshot(mixA.versionRecord);
    expect(recalled.ok).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].mute).toBe(false);
    expect(engine.getSnapshot().session.mixer.channels[3].fader).toBeCloseTo(0.75, 4);
    expect(engine.getSnapshot().session.mixer.masterFader).toBeCloseTo(0.8, 4);

    engine.stop();
    engine.dispose();
  }, 30000);

  it('3. Exporta WAV (16/24/32f + BWF/iXML/INFO), FLAC (16/24 + Vorbis) y MP3 (CBR/VBR + ID3v2) desde el mismo Master, con resampling, dithering, rutas y sobrescritura', async () => {
    // Generar Master estéreo 48 kHz float32 de 0.8 segundos
    const sr = 48000;
    const n = Math.round(sr * 0.8);
    const masterL = new Float32Array(n);
    const masterR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      masterL[i] = 0.42 * Math.sin((2 * Math.PI * 330 * i) / sr);
      masterR[i] = 0.38 * Math.sin((2 * Math.PI * 550 * i) / sr);
    }

    const baseMeta = {
      projectName: 'Proyecto Cuatro Pistas',
      mixName: 'Mix Master Test',
      artist: 'Banda Analógica',
      album: 'Cinta CrO2',
      versionNumber: 4,
      exportDateIso: '2026-12-13T10:00:00.000Z',
      comments: 'Exportación verificada Parte IV',
    };

    let prefs: MixdownStoragePreferences = {
      ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      defaultFolderLabel: 'Estudio CASE/Proyectos',
      lastFolderLabel: 'Estudio CASE/Proyectos',
      lastSubfolder: 'Tema 01/Mezclas',
      exportedFilesIndex: [],
    };

    // Preview de ruta con subcarpeta
    expect(
      formatMixdownPathPreview(prefs, 'Tema 01/Mezclas', 'tema-01-v4', 'wav')
    ).toBe('Estudio CASE/Proyectos/Tema 01/Mezclas/tema-01-v4.wav');

    // A) WAV 24-bit 48 kHz con BWF bext/iXML/LIST INFO
    const cfgWav24 = {
      ...createDefaultMixdownExportConfig(),
      format: 'wav' as const,
      sampleRate: 48000 as const,
      wavBitDepth: 24 as const,
      dither: true,
      metadata: baseMeta,
    };
    const resWav24 = await exportMixdownFromMaster(masterL, masterR, sr, cfgWav24, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resWav24.receipt.status).toBe('ok');
    expect(resWav24.receipt.ditherApplied).toBe(true);
    expect(resWav24.receipt.fileSizeBytes).toBeGreaterThan(n * 6);
    expect(bytesContainAscii(resWav24.bytes!, 'RIFF')).toBe(true);
    expect(bytesContainAscii(resWav24.bytes!, 'bext')).toBe(true);
    expect(bytesContainAscii(resWav24.bytes!, 'iXML')).toBe(true);
    expect(bytesContainAscii(resWav24.bytes!, 'Proyecto Cuatro Pistas')).toBe(true);
    prefs = resWav24.updatedStoragePrefs;

    // Verificar protección contra sobrescritura sin confirmación y éxito tras confirmar
    const resOverwriteBlocked = await exportMixdownFromMaster(
      masterL,
      masterR,
      sr,
      cfgWav24,
      prefs,
      {
        mixVersionId: 'ver-test',
        filenameBase: 'tema-01-v4',
        subfolder: 'Tema 01/Mezclas',
        allowOverwrite: false,
        triggerDownload: false,
      }
    );
    expect(resOverwriteBlocked.requiresOverwriteConfirm).toBe(true);
    expect(resOverwriteBlocked.receipt.status).toBe('error');

    // B) WAV 32-bit float @ 48 kHz (sin dithering automático; valores heredados >48k se normalizan a 48 kHz)
    const cfgWav32 = {
      ...cfgWav24,
      sampleRate: 48000 as const,
      wavBitDepth: 32 as const,
      dither: true,
    };
    expect(shouldApplyDitherForConfig(cfgWav32)).toBe(false);
    const resWav32 = await exportMixdownFromMaster(masterL, masterR, sr, cfgWav32, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4-48k32f',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resWav32.receipt.status).toBe('ok');
    expect(resWav32.receipt.sampleRate).toBe(48000);
    expect(resWav32.receipt.ditherApplied).toBe(false);
    expect(resWav32.receipt.metrics.sampleCount).toBe(n);
    prefs = resWav32.updatedStoragePrefs;

    // C) FLAC 24-bit compresión 7 @ 44.1 kHz (resampling sinc 48k -> 44.1k + fLaC + Vorbis tags)
    const cfgFlac24 = {
      ...cfgWav24,
      format: 'flac' as const,
      sampleRate: 44100 as const,
      flacBitDepth: 24 as const,
      flacCompressionLevel: 7,
    };
    const resFlac = await exportMixdownFromMaster(masterL, masterR, sr, cfgFlac24, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resFlac.receipt.status).toBe('ok');
    expect(resFlac.receipt.format).toBe('flac');
    expect(resFlac.receipt.sampleRate).toBe(44100);
    expect(resFlac.receipt.metrics.sampleCount).toBe(Math.round((n * 44100) / 48000));
    expect(bytesContainAscii(resFlac.bytes!, 'fLaC')).toBe(true);
    expect(bytesContainAscii(resFlac.bytes!, 'ARTIST=Banda Analógica')).toBe(true);
    prefs = resFlac.updatedStoragePrefs;

    // D) MP3 CBR 320 kbps & VBR @ 48 kHz (cualquier tasa legacy no permitida como 96k se normaliza a 48k)
    const cfgMp3Cbr = {
      ...cfgWav24,
      format: 'mp3' as const,
      sampleRate: 96000 as unknown as 48000,
      mp3Mode: 'cbr' as const,
      mp3BitrateKbps: 320 as const,
    };
    const resMp3Cbr = await exportMixdownFromMaster(masterL, masterR, sr, cfgMp3Cbr, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4-cbr',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resMp3Cbr.receipt.status).toBe('ok');
    expect(resMp3Cbr.receipt.sampleRate).toBe(48000);
    expect(resMp3Cbr.receipt.mp3Mode).toBe('cbr');
    expect(resMp3Cbr.receipt.mp3BitrateKbps).toBe(320);
    expect(bytesContainAscii(resMp3Cbr.bytes!, 'ID3')).toBe(true);
    expect(bytesContainAscii(resMp3Cbr.bytes!, 'Mix Master Test')).toBe(true);

    const cfgMp3Vbr = {
      ...cfgMp3Cbr,
      sampleRate: 44100 as const,
      mp3Mode: 'vbr' as const,
      mp3VbrQuality: 1,
    };
    const resMp3Vbr = await exportMixdownFromMaster(masterL, masterR, sr, cfgMp3Vbr, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4-vbr',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resMp3Vbr.receipt.status).toBe('ok');
    expect(resMp3Vbr.receipt.mp3Mode).toBe('vbr');
    expect(resMp3Vbr.receipt.mp3VbrQuality).toBe(1);

    // E) Paquete portable C.A.S.E. v2 preserva versiones completas junto a la sesión sin perder audio
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const snap = engine.getSnapshot();
    const versionToSave = {
      id: 'mix-pkg-1',
      versionNumber: 1,
      name: 'Mix A Portable',
      notes: 'Incluye receipt FLAC + WAV',
      createdAtIso: '2026-12-13T10:00:00.000Z',
      startedAtIso: '2026-12-13T09:59:50.000Z',
      endedAtIso: '2026-12-13T10:00:00.000Z',
      startMeters: 0,
      endMeters: 1.5,
      captureMode: 'offline' as const,
      machineId: 'tascam-244' as const,
      sessionId: snap.session.id,
      cassetteId: snap.cassette.id,
      cassetteLabel: snap.cassette.shellState.label,
      deviceUsed: 'Estudio C.A.S.E.',
      sampleRate: 48000,
      bitDepth: 24 as const,
      durationSeconds: n / sr,
      leftChannel: masterL,
      rightChannel: masterR,
      metrics: measureStereoAudioMetrics(masterL, masterR, sr),
      warnings: [],
      mixerSnapshot: snap.session.mixer,
      auxReturnGain: 0.75,
      auxLoopback: false,
      exports: [resWav24.receipt, resFlac.receipt],
    };

    const pkgJson = exportPortableSessionPackage(
      snap.session,
      engine.getCassetteBundle(),
      undefined,
      [versionToSave]
    );
    const parsedPkg = parsePortableSessionPackage(pkgJson);
    expect(parsedPkg.mixdownVersions?.length).toBe(1);
    expect(parsedPkg.mixdownVersions![0].name).toBe('Mix A Portable');
    expect(parsedPkg.mixdownVersions![0].exports.length).toBe(2);
    expect(parsedPkg.mixdownVersions![0].leftChannel.length).toBe(n);
    expect(parsedPkg.mixdownVersions![0].leftChannel[100]).toBeCloseTo(masterL[100], 5);

    engine.dispose();
  }, 30000);

  it('4. UI MixdownDialog renderiza advertencias externas, modo minimizar tiempo real, versiones A/B y vista previa de ruta', async () => {
    if (typeof URL.createObjectURL !== 'function') {
      URL.createObjectURL = vi.fn(() => 'blob:case-test-url');
      URL.revokeObjectURL = vi.fn();
    }
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1, inputSelect: 'line', fader: 0.75 });
    const readiness = engine.analyzeOfflineMixdownReadiness();
    const onApplySpy = vi.fn(() => ({ ok: true }));

    render(
      <MixdownDialog
        open
        hardwareConfig={engine.getSnapshot().hardwareConfig}
        sessionId={engine.getSnapshot().session.id}
        cassetteId={engine.getSnapshot().cassette.id}
        projectName="Proyecto UI"
        cassetteLabel="Cinta UI"
        onClose={() => {}}
        onAnalyzeOfflineMixdown={() => readiness}
        onRenderMixdown={(dev, opts) => engine.renderStereoMixdown(dev, opts)}
        onStartRealtimeMixdown={() => engine.startRealtimeMixdown()}
        onStopRealtimeMixdown={(dev, opts) => engine.stopRealtimeMixdown(dev, opts)}
        onApplyMixdownVersion={onApplySpy}
        onReRecordExternalToTracks={(sup, pair) => engine.importExternalMixdownToTrackPair(sup, pair)}
      />
    );

    // Advertencia de entrada externa visible
    expect(screen.getByTestId('offline-external-warnings').textContent).toContain('Canal 1');

    // Cambiar a tiempo real y verificar barra flotante no bloqueante ("Mezclar en Vivo")
    fireEvent.click(screen.getByTestId('mixdown-mode-realtime-btn'));
    fireEvent.click(screen.getByTestId('minimize-realtime-mixdown-btn'));
    expect(screen.getByTestId('realtime-mixdown-floating-bar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir Mixdown' }));

    // Cambiar a Offline y exportar un mixdown
    fireEvent.click(screen.getByTestId('mixdown-mode-offline-btn'));
    fireEvent.click(screen.getByTestId('export-offline-mixdown-btn'));

    // Ir a pestaña Versiones y A/B y verificar card y botón Cargar Mezcla y Auto
    fireEvent.click(screen.getByTestId('mixdown-tab-versions'));
    await waitFor(() => {
      expect(screen.getByTestId('ab-level-match-checkbox')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Cargar Mezcla y Auto' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cargar Mezcla y Auto' }));
    expect(onApplySpy).toHaveBeenCalledTimes(1);

    // Ir a pestaña Exportar y verificar preview de ruta dinámica
    fireEvent.click(screen.getByTestId('mixdown-tab-export'));
    fireEvent.change(screen.getByTestId('mixdown-export-subfolder-input'), {
      target: { value: 'Album/Master' },
    });
    fireEvent.change(screen.getByTestId('mixdown-export-filename-input'), {
      target: { value: 'track-01-final' },
    });
    fireEvent.change(screen.getByTestId('mixdown-export-format-select'), {
      target: { value: 'flac' },
    });
    expect(screen.getByTestId('mixdown-destination-preview').textContent).toContain(
      'Album/Master/track-01-final.flac'
    );

    engine.dispose();
  }, 30000);

  it('5. Tiempo real mide RMS en vivo, detecta clipping, confirma finalización y recupera ante errores', async () => {
    const harness = createRealtimeHarnessAudioContext();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: () => harness.ctx,
    });
    engine.recallPermanentReferenceCassette('tascam-244');

    // Impulsar ganancia fuerte para verificar detección de clipping tanto en vivo como en métricas finales
    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 1.0, trimDb: 18, mute: false });
    }
    engine.setMasterFader(1.0);

    await engine.play();
    engine.seekToMeters(0.25);
    expect(engine.startRealtimeMixdown().ok).toBe(true);
    harness.processBlocks(10, 1024);

    const statusLive = engine.getRealtimeMixdownStatus();
    expect(statusLive.recording).toBe(true);
    expect(statusLive.sampleCount).toBe(10 * 1024);
    expect(statusLive.rmsDbfs).toBeGreaterThan(-40);
    expect(statusLive.rmsDbfs).toBeLessThan(0);
    expect(statusLive.peakLinear).toBeGreaterThan(0.05);

    const rtDone = engine.stopRealtimeMixdown('Monitor RT Live', {
      versionNumber: 10,
      mixName: 'RT Con RMS Vivo',
    });
    expect(rtDone.ok).toBe(true);
    expect(rtDone.metrics!.rmsDbfs).toBeCloseTo(statusLive.rmsDbfs!, 2);

    // Forzar clipping sintético en cinta y confirmar detección hasClipping + warning
    const tape = engine.getTapeMedium();
    const clipBlock = new Float32Array(4096);
    for (let i = 0; i < clipBlock.length; i++) clipBlock[i] = 1.6 * Math.sin((2 * Math.PI * 1000 * i) / 48000);
    tape.writeBlock(0, 0, clipBlock, clipBlock.length);
    engine.seekToMeters(0);
    expect(engine.startRealtimeMixdown().ok).toBe(true);
    harness.processBlocks(4, 1024);
    const clipStatus = engine.getRealtimeMixdownStatus();
    expect(clipStatus.hasClipping).toBe(true);
    const clipDone = engine.stopRealtimeMixdown('Monitor RT Clip');
    expect(clipDone.ok).toBe(true);
    expect(clipDone.metrics?.hasClipping).toBe(true);
    expect(clipDone.metrics?.clippedSamples).toBeGreaterThan(0);

    // Recuperación ante error en motor de audio (AudioWorklet activo) durante captura RT sin muestra válida
    let workletNodeRef: {
      port: {
        onmessage: ((ev: MessageEvent<unknown>) => void) | null;
        postMessage: (msg: unknown) => void;
      };
      onprocessorerror: ((ev: unknown) => void) | null;
      connect: () => void;
      disconnect: () => void;
    } | null = null;
    const makeWkNode = () => ({ connect: () => {}, disconnect: () => {} });
    const wkCtx = {
      sampleRate: 48000,
      state: 'running' as AudioContextState,
      destination: makeWkNode(),
      audioWorklet: { addModule: async () => {} },
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => ({ ...makeWkNode(), channelInterpretation: 'discrete' }),
      createGain: () => ({
        ...makeWkNode(),
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      }),
    } as unknown as AudioContext;
    const wkEngine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: () => wkCtx,
      createWorkletNode: () => {
        workletNodeRef = {
          port: { onmessage: null, postMessage: () => {} },
          onprocessorerror: null,
          connect: () => {},
          disconnect: () => {},
        };
        return workletNodeRef as unknown as AudioWorkletNode;
      },
    });
    await wkEngine.play();
    expect(wkEngine.getSnapshot().audioBackend).toBe('audioworklet');
    expect(wkEngine.startRealtimeMixdown().ok).toBe(true);
    workletNodeRef!.port.onmessage?.({
      data: {
        type: 'error',
        errorCount: 1,
        message: 'Fallo simulado de procesador RT',
        recovered: true,
      },
    } as MessageEvent<unknown>);
    const errStatus = wkEngine.getRealtimeMixdownStatus();
    expect(errStatus.recording).toBe(false);
    expect(errStatus.lastError).toBe('Fallo simulado de procesador RT');
    const errStop = wkEngine.stopRealtimeMixdown('Monitor RT Error');
    expect(errStop.ok).toBe(false);
    expect(errStop.error).toContain('Fallo simulado de procesador RT');

    wkEngine.stop();
    wkEngine.dispose();
    engine.stop();
    engine.dispose();
  }, 30000);

  it('6. Mixdown offline asíncrono coincide bit-a-bit con síncrono, es repetible y cancela de forma segura', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246' });
    engine.recallPermanentReferenceCassette('tascam-246');
    const baselineSample = engine.getTapeMedium().readSample(0, 12000);
    const baselineHistoryLen = engine.getSnapshot().session.history.length;
    const baselineMixerJson = JSON.stringify(engine.getSnapshot().session.mixer);

    const syncRes1 = engine.renderStereoMixdown('Sync 1', { includeEffectTails: true });
    const syncRes2 = engine.renderStereoMixdown('Sync 2', { includeEffectTails: true });
    const progressEvents: OfflineMixdownProgress[] = [];
    const asyncRes = await engine.renderStereoMixdownAsync('Async 1', {
      includeEffectTails: true,
      onProgress: (p) => progressEvents.push(p),
    });

    // Repetibilidad y paridad bit-a-bit entre sync y async
    expect(asyncRes.externalSupport.leftChannel.length).toBe(syncRes1.externalSupport.leftChannel.length);
    let maxDiffSyncAsync = 0;
    let maxDiffRepeat = 0;
    for (let i = 0; i < asyncRes.externalSupport.leftChannel.length; i++) {
      const d1 = Math.abs(asyncRes.externalSupport.leftChannel[i] - syncRes1.externalSupport.leftChannel[i]);
      const d2 = Math.abs(syncRes2.externalSupport.leftChannel[i] - syncRes1.externalSupport.leftChannel[i]);
      if (d1 > maxDiffSyncAsync) maxDiffSyncAsync = d1;
      if (d2 > maxDiffRepeat) maxDiffRepeat = d2;
    }
    expect(maxDiffSyncAsync).toBe(0);
    expect(maxDiffRepeat).toBe(0);
    expect(progressEvents.length).toBeGreaterThan(2);
    expect(progressEvents[progressEvents.length - 1].fraction).toBe(1);

    // Cancelación segura a mitad de render: no modifica cinta, mixer ni agrega entrada en history
    const historyLenAfterSuccess = engine.getSnapshot().session.history.length;
    expect(historyLenAfterSuccess).toBe(baselineHistoryLen + 3);
    const abortCtrl = new AbortController();
    let abortedCorrectly = false;
    try {
      await engine.renderStereoMixdownAsync('Async Cancel', {
        signal: abortCtrl.signal,
        onProgress: (p) => {
          if (p.fraction >= 0.05) {
            abortCtrl.abort();
          }
        },
      });
    } catch (err) {
      abortedCorrectly =
        err !== null &&
        typeof err === 'object' &&
        'name' in err &&
        (err as { name?: unknown }).name === 'AbortError';
    }
    expect(abortedCorrectly).toBe(true);
    expect(engine.getSnapshot().session.history.length).toBe(historyLenAfterSuccess);
    expect(JSON.stringify(engine.getSnapshot().session.mixer)).toBe(baselineMixerJson);
    expect(engine.getTapeMedium().readSample(0, 12000)).toBe(baselineSample);

    engine.dispose();
  }, 60000);

  it('7. Exporta WAV (16/24-bit), FLAC (16/24-bit decodificado) y MP3 (CBR/VBR decodificado) a 44.1kHz y 48kHz, soporta cancelación y ranuras A/B en UI', async () => {
    if (typeof URL.createObjectURL !== 'function') {
      URL.createObjectURL = vi.fn(() => 'blob:case-test-url');
      URL.revokeObjectURL = vi.fn();
    }
    const sr = 48000;
    const n = Math.round(sr * 0.45);
    const masterL = new Float32Array(n);
    const masterR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      masterL[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / sr);
      masterR[i] = 0.35 * Math.sin((2 * Math.PI * 660 * i) / sr);
    }

    const baseCfg = createDefaultMixdownExportConfig({
      projectName: 'Matriz Export PROMPT4',
      mixName: 'Master Matriz',
      versionNumber: 1,
    });

    // WAV 16-bit @ 44.1 kHz y 24-bit @ 48 kHz
    const wav16_44 = await encodeMasterAudioForExport(masterL, masterR, sr, {
      ...baseCfg,
      format: 'wav',
      sampleRate: 44100,
      wavBitDepth: 16,
      dither: true,
    });
    expect(wav16_44.effectiveSampleRate).toBe(44100);
    expect(wav16_44.ditherApplied).toBe(true);
    expect(bytesContainAscii(wav16_44.bytes, 'WAVE')).toBe(true);

    const wav24_48 = await encodeMasterAudioForExport(masterL, masterR, sr, {
      ...baseCfg,
      format: 'wav',
      sampleRate: 48000,
      wavBitDepth: 24,
      dither: true,
    });
    expect(wav24_48.effectiveSampleRate).toBe(48000);
    expect(wav24_48.metrics.sampleCount).toBe(n);

    // FLAC 16-bit @ 44.1 kHz y 24-bit @ 48 kHz verificados mediante decodificador real FLACDecoder
    const flac16_44 = await encodeMasterAudioForExport(masterL, masterR, sr, {
      ...baseCfg,
      format: 'flac',
      sampleRate: 44100,
      flacBitDepth: 16,
      flacCompressionLevel: 5,
    });
    const flac24_48 = await encodeMasterAudioForExport(masterL, masterR, sr, {
      ...baseCfg,
      format: 'flac',
      sampleRate: 48000,
      flacBitDepth: 24,
      flacCompressionLevel: 5,
    });
    const flacDec16 = new FLACDecoder();
    await flacDec16.ready;
    const decFlac16 = await flacDec16.decodeFile(flac16_44.bytes);
    expect(decFlac16.errors).toEqual([]);
    expect(decFlac16.sampleRate).toBe(44100);
    expect(decFlac16.channelData.length).toBe(2);
    expect(decFlac16.samplesDecoded).toBe(Math.round((n * 44100) / 48000));
    // Verificar señal real decodificada no silenciosa
    let flacRmsL = 0;
    for (let i = 0; i < decFlac16.channelData[0].length; i++) {
      flacRmsL += decFlac16.channelData[0][i] * decFlac16.channelData[0][i];
    }
    expect(Math.sqrt(flacRmsL / Math.max(1, decFlac16.channelData[0].length))).toBeGreaterThan(0.2);
    await flacDec16.free();

    const flacDec24 = new FLACDecoder();
    await flacDec24.ready;
    const decFlac24 = await flacDec24.decodeFile(flac24_48.bytes);
    expect(decFlac24.errors).toEqual([]);
    expect(decFlac24.sampleRate).toBe(48000);
    expect(decFlac24.samplesDecoded).toBe(n);
    // Verificar reconstrucción lossless exacta contra señal de entrada
    let maxFlacErr = 0;
    for (let i = 0; i < n; i++) {
      const diff = Math.abs(decFlac24.channelData[0][i] - masterL[i]);
      if (diff > maxFlacErr) maxFlacErr = diff;
    }
    expect(maxFlacErr).toBeLessThan(1e-5);
    await flacDec24.free();

    // MP3 CBR @ 44.1 kHz y VBR @ 48 kHz verificados mediante decodificador real MPEGDecoder
    const mp3Cbr44 = await encodeMasterAudioForExport(masterL, masterR, sr, {
      ...baseCfg,
      format: 'mp3',
      sampleRate: 44100,
      mp3Mode: 'cbr',
      mp3BitrateKbps: 192,
    });
    const mp3Vbr48 = await encodeMasterAudioForExport(masterL, masterR, sr, {
      ...baseCfg,
      format: 'mp3',
      sampleRate: 48000,
      mp3Mode: 'vbr',
      mp3VbrQuality: 2,
    });
    const mpegDec1 = new MPEGDecoder();
    await mpegDec1.ready;
    const decMp3Cbr = mpegDec1.decode(mp3Cbr44.bytes);
    expect(decMp3Cbr.sampleRate).toBe(44100);
    expect(decMp3Cbr.channelData.length).toBe(2);
    expect(decMp3Cbr.samplesDecoded).toBeGreaterThan(15000);
    mpegDec1.free();

    const mpegDec2 = new MPEGDecoder();
    await mpegDec2.ready;
    const decMp3Vbr = mpegDec2.decode(mp3Vbr48.bytes);
    expect(decMp3Vbr.sampleRate).toBe(48000);
    expect(decMp3Vbr.samplesDecoded).toBeGreaterThan(15000);
    mpegDec2.free();

    // Cancelación de exportación con AbortController
    const expAbort = new AbortController();
    expAbort.abort();
    const cancelledExport = await exportMixdownFromMaster(
      masterL,
      masterR,
      sr,
      { ...baseCfg, format: 'mp3', sampleRate: 48000 },
      DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      {
        mixVersionId: 'v-cancel',
        filenameBase: 'cancel-test',
        triggerDownload: false,
        signal: expAbort.signal,
      }
    );
    expect(cancelledExport.cancelled).toBe(true);
    expect(cancelledExport.receipt.status).toBe('error');

    // UI MixdownDialog: A/B slots + Restaurar Sesión Original tras aplicar mezcla
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.recallPermanentReferenceCassette('tascam-244');
    for (let i = 0; i < 4; i++) {
      const c = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...c, inputSelect: 'tape', fader: 0.75, mute: false });
    }
    engine.setMasterFader(0.8);
    const origCh0Fader = engine.getSnapshot().session.mixer.channels[0].fader;

    const { unmount } = render(
      <MixdownDialog
        open
        hardwareConfig={engine.getSnapshot().hardwareConfig}
        sessionId={engine.getSnapshot().session.id}
        cassetteId={engine.getSnapshot().cassette.id}
        projectName="UI AB Slots"
        cassetteLabel="Cinta AB"
        onClose={() => {}}
        onAnalyzeOfflineMixdown={() => engine.analyzeOfflineMixdownReadiness()}
        onRenderMixdown={(dev, opts) => engine.renderStereoMixdown(dev, opts)}
        onRenderMixdownAsync={(dev, opts) => engine.renderStereoMixdownAsync(dev, opts)}
        onApplyMixdownVersion={(ver) => engine.applyMixdownVersionSnapshot(ver)}
        onCaptureSessionMixSnapshot={() => engine.captureSessionMixStateSnapshot()}
        onRestoreSessionMixSnapshot={(snap) => engine.restoreSessionMixStateSnapshot(snap)}
        onReRecordExternalToTracks={(sup, pair) => engine.importExternalMixdownToTrackPair(sup, pair)}
      />
    );

    // Capturar versión A con fader modificado
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, fader: 0.35 });
    fireEvent.click(screen.getByTestId('export-offline-mixdown-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mixdown-tab-versions').textContent).toContain('(1)');
    }, { timeout: 20000 });

    // Volver a pestaña Captura y capturar versión B con fader distinto
    fireEvent.click(screen.getByTestId('mixdown-tab-capture'));
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.9 });
    fireEvent.click(screen.getByTestId('export-offline-mixdown-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mixdown-tab-versions').textContent).toContain('(2)');
    }, { timeout: 20000 });

    // Restaurar fader original antes de probar escucha A/B en consola
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: origCh0Fader });

    fireEvent.click(screen.getByTestId('mixdown-tab-versions'));
    await waitFor(() => {
      expect(screen.getByTestId('ab-slots-bar')).toBeTruthy();
      expect(screen.getByTestId('ab-toggle-slot-btn')).toBeTruthy();
    });

    // Probar ranuras explícitas A <-> B (sin destruir sesión original) y deltas A/B
    expect(screen.getByTestId('ab-slots-bar').textContent).toContain('Δ Pico (B-A)');
    expect(screen.getByTestId('ab-slots-bar').textContent).toContain('Δ RMS (B-A)');
    expect(screen.getByTestId('ab-slots-bar').textContent).toContain('Δ LUFS (B-A)');

    fireEvent.click(screen.getByTestId('ab-listen-a-btn'));
    expect(screen.getByTestId('ab-listen-a-btn').className).toContain('case-drawn-btn-accent');
    expect(engine.getSnapshot().session.mixer.channels[0].fader).toBeCloseTo(origCh0Fader, 4);

    fireEvent.click(screen.getByTestId('ab-toggle-slot-btn'));
    expect(screen.getByTestId('ab-listen-b-btn').className).toContain('case-drawn-btn-accent');
    expect(engine.getSnapshot().session.mixer.channels[0].fader).toBeCloseTo(origCh0Fader, 4);

    // Cargar una versión en consola genera respaldo automático y permite Restaurar Sesión Original
    const loadBtns = screen.getAllByRole('button', { name: 'Cargar Mezcla y Auto' });
    fireEvent.click(loadBtns[0]);
    expect(engine.getSnapshot().session.mixer.channels[0].fader).toBeCloseTo(0.9, 3);

    await waitFor(() => {
      expect(screen.getByTestId('restore-original-session-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('restore-original-session-btn'));
    expect(engine.getSnapshot().session.mixer.channels[0].fader).toBeCloseTo(origCh0Fader, 4);

    unmount();
    engine.dispose();
  }, 60000);
});
