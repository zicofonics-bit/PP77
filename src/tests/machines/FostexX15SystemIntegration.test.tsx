// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { AudioEngine } from '../../engine/AudioEngine';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  FOSTEX_X15_CASSETTE_FORMAT,
  FOSTEX_X15_CONFIG,
  FOSTEX_X15_HARDWARE_CONFIG,
} from '../../machines/fostexX15/FostexX15Config';
import { FostexX15System } from '../../machines/fostexX15/FostexX15System';
import {
  formatChronologicalMachineMenuLabel,
  listRegisteredMachines,
} from '../../machines/MachineRegistry';
import { createDefaultFostexX15SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine, normalizeLoadedSession } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

afterEach(() => {
  cleanup();
});

function measureRms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / n);
}

describe('Integración Completa Fostex X-15 Multitracker (1983) en C.A.S.E.', () => {
  it('1. Registra fostex-x15 en orden cronológico (1983) con 2 canales en mixer y preserva compatibilidad de demo e importación de 4 pistas', () => {
    const machines = listRegisteredMachines();
    const x15Meta = machines.find((m) => m.machineId === 'fostex-x15');
    expect(x15Meta).toBeDefined();
    expect(x15Meta!.releaseYear).toBe(1983);
    expect(formatChronologicalMachineMenuLabel(x15Meta!)).toBe('Fostex X-15 (1983)');

    const engine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    const snap = engine.getSnapshot();
    expect(snap.hardwareConfig.identity.machineId).toBe('fostex-x15');
    // Mixer con 2 canales físicos (A y B), cassette con 4 pistas independientes
    expect(snap.session.mixer.channels).toHaveLength(2);
    expect(snap.session.tracks).toHaveLength(4);
    expect(snap.hardwareConfig.tapeSpeed.nominalSpeedIps).toBeCloseTo(1.875, 4);

    // Importar audio directamente en pistas 3 y 4 (índices 2 y 3) NO corrompe el arreglo de 2 canales A/B
    const tone = new Float32Array(2048);
    for (let i = 0; i < tone.length; i++) {
      tone[i] = 0.08 * Math.sin((2 * Math.PI * 520 * i) / PROJECT_SAMPLE_RATE);
    }
    engine.importFloat32ToTrack(2, tone, PROJECT_SAMPLE_RATE, 'pista3.wav', {
      replaceFullTrack: true,
    });
    engine.importFloat32ToTrack(3, tone, PROJECT_SAMPLE_RATE, 'pista4.wav', {
      replaceFullTrack: true,
    });

    const afterImport = engine.getSnapshot();
    expect(afterImport.session.mixer.channels).toHaveLength(2);
    expect(afterImport.session.tracks[2].recordings.length).toBeGreaterThan(0);
    expect(afterImport.session.tracks[3].recordings.length).toBeGreaterThan(0);

    engine.dispose();
  }, 30000);

  it('2. Permite grabación interna REMIX (ping-pong) sin micrófono, bounceTracks 4×2 y mixdown estéreo offline', async () => {
    let workletCore: WorkletProcessorCore | null = null;
    const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    const fakeCtx = {
      sampleRate: PROJECT_SAMPLE_RATE,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: { addModule: vi.fn(async () => {}) },
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createChannelMerger: vi.fn(() => mockNode()),
      createGain: vi.fn(() => mockNode()),
      createScriptProcessor: vi.fn(() => mockNode()),
    };
    const engine = new AudioEngine(undefined, {
      machineId: 'fostex-x15',
      createAudioContext: () => fakeCtx as unknown as AudioContext,
      createWorkletNode: () => {
        const node = {
          port: {
            onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
            postMessage: (data: unknown) => workletCore?.handleMessage(data),
          },
          onprocessorerror: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        workletCore = new WorkletProcessorCore(
          PROJECT_SAMPLE_RATE,
          (outbound) => {
            node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
          },
          undefined,
          'fostex-x15'
        );
        return node as unknown as AudioWorkletNode;
      },
      workletModuleUrl: '/mock/worklet.js',
    });

    const sr = PROJECT_SAMPLE_RATE;
    const toneA = new Float32Array(sr * 0.25);
    const toneB = new Float32Array(sr * 0.25);
    for (let i = 0; i < toneA.length; i++) {
      toneA[i] = 0.08 * Math.sin((2 * Math.PI * 330 * i) / sr);
      toneB[i] = 0.08 * Math.sin((2 * Math.PI * 495 * i) / sr);
    }
    engine.importFloat32ToTrack(0, toneA, sr, 'tr1.wav', { replaceFullTrack: true });
    engine.importFloat32ToTrack(1, toneB, sr, 'tr2.wav', { replaceFullTrack: true });

    // Armar grabación REMIX en Canal A -> Pista 3 sin micrófono externo
    engine.updateFostexX15Extension((prev) => ({
      ...prev,
      channels: [
        { ...prev.channels[0], inputSelect: 'remix', recAssign: 3, fader: 0.75 },
        { ...prev.channels[1], inputSelect: 'line', recAssign: 'safe' },
      ],
      monmix: [
        { trackNumber: 1, gain: 0.8, pan: -1 },
        { trackNumber: 2, gain: 0.8, pan: -1 },
        { trackNumber: 3, gain: 0, pan: 0 },
        { trackNumber: 4, gain: 0, pan: 0 },
      ],
    }));

    const recStart = await engine.startOrPunchInRecord();
    expect(recStart.ok).toBe(true);
    engine.stop();

    // Dejar libre la pista destino 3 (índice 2) tras la grabación de prueba / demo antes del bounce
    engine.getTapeMedium().eraseRange(2, 0, engine.getTapeMedium().totalSamplesPerTrack, 0);
    engine.getTapeMedium().eraseRange(3, 0, engine.getTapeMedium().totalSamplesPerTrack, 0);
    engine.getSnapshot().session.tracks[2].recordings = [];
    engine.getSnapshot().session.tracks[3].recordings = [];

    // Bounce guiado MONMIX -> REMIX hacia Pista 3 (índice 2)
    const bounceRes = engine.bounceTracks([0, 1], 2);
    expect(bounceRes.ok).toBe(true);
    expect(engine.getSnapshot().session.tracks[2].recordings.length).toBeGreaterThan(0);

    // Exportar mixdown estéreo offline (forzando recAssign safe internamente para no mutear pistas)
    const mixRes = engine.renderStereoMixdown('Fostex X-15 Mixdown Test');
    expect(mixRes.wavBlob.size).toBeGreaterThan(44);
    expect(mixRes.externalSupport.leftChannel.length).toBeGreaterThan(0);
    expect(measureRms(mixRes.externalSupport.leftChannel, Math.floor(sr * 0.05))).toBeGreaterThan(0.001);

    engine.dispose();
  }, 30000);

  it('3. WorkletProcessorCore y Serialización Portable preservan extensión Fostex X-15 (A/B, MONMIX, Dolby B, PHONES, Pitch)', () => {
    const outbound: unknown[] = [];
    const core = new WorkletProcessorCore(
      PROJECT_SAMPLE_RATE,
      (msg) => outbound.push(msg),
      undefined,
      'fostex-x15'
    );

    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.dolbyBEnabled = false;
    ext.phonesLevel = 0.42;
    ext.pitchFraction = -0.1;
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'mic', trimDb: 28, bassDb: 6, trebleDb: -4, recAssign: 3 };
    ext.monmix[1] = { trackNumber: 2, gain: 0.88, pan: -0.75 };

    core.handleMessage({ type: 'fostexX15Extension', extension: ext });
    core.handleMessage({ type: 'record' });

    const inA = new Float32Array(128).fill(0.02);
    const inB = new Float32Array(128).fill(0);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    core.process([inA, inB], outL, outR, 128);

    const engine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    engine.updateFostexX15Extension(ext);
    const json = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
    const parsed = parsePortableSessionPackage(json);

    const fresh = new AudioEngine();
    fresh.loadFullSession(parsed.session, parsed.cassette);
    const restored = fresh.getFostexX15Extension();
    expect(fresh.getSnapshot().hardwareConfig.identity.machineId).toBe('fostex-x15');
    expect(restored.dolbyBEnabled).toBe(false);
    expect(restored.phonesLevel).toBeCloseTo(0.42, 4);
    expect(restored.pitchFraction).toBeCloseTo(-0.1, 4);
    expect(restored.channels[0].recAssign).toBe(3);
    expect(restored.channels[0].bassDb).toBe(6);
    expect(restored.monmix[1].gain).toBeCloseTo(0.88, 4);
    expect(restored.monmix[1].pan).toBeCloseTo(-0.75, 4);

    engine.dispose();
    fresh.dispose();
  }, 30000);

  it('4. Interfaz UI FostexX15ConsoleView en App permite cambiar a X-15, operar controles 4×2, Dolby B y muestra alerta de realimentación Ping-Pong', async () => {
    render(React.createElement(App));

    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(switcher, { target: { value: 'fostex-x15' } });
    });

    expect(screen.getByTestId('active-session-machine-label').textContent).toBe('Fostex X-15 (1983)');
    expect(await screen.findByTestId('fostex-x15-console-view')).toBeTruthy();
    expect(screen.getByTestId('x15-dual-led-meter')).toBeTruthy();
    expect(screen.getByTestId('x15-red-cassette-door')).toBeTruthy();

    // No hay advertencia de feedback por defecto
    expect(screen.queryByTestId('x15-feedback-warning')).toBeNull();

    // Activar REMIX en Canal A + REC TRACK 1 (con MONMIX 1 abierto por defecto) -> aparece alerta de realimentación real
    act(() => {
      fireEvent.click(screen.getByTestId('x15-ch-A-input-remix'));
      fireEvent.click(screen.getByTestId('x15-rec-A-1'));
    });

    expect(screen.getByTestId('x15-feedback-warning')).toBeTruthy();

    // Pulsar botón rápido para poner MONMIX de pista destino en 0 -> desaparece el lazo de realimentación
    act(() => {
      fireEvent.click(screen.getByTestId('x15-zero-feedback-monmix-btn'));
    });
    expect(screen.queryByTestId('x15-feedback-warning')).toBeNull();

    // Conmutar Dolby B (LA2730)
    const dolbyBtn = screen.getByTestId('x15-dolby-b-toggle');
    expect(dolbyBtn.textContent).toContain('ON');
    act(() => {
      fireEvent.click(dolbyBtn);
    });
    expect(dolbyBtn.textContent).toContain('OFF');
  }, 30000);

  it('5. Inicializa nueva sesión y modelo Fostex X-15 con todos los canales en OFF y botón OFF seleccionado en UI', async () => {
    const initSession = createInitialSessionForMachine({
      id: 'sess-x15-init',
      cassetteId: 'cas-x15-init',
      machineId: 'fostex-x15',
      sampleRate: PROJECT_SAMPLE_RATE,
    });
    expect(initSession.machineExtensions?.['fostex-x15']?.channels.map((c) => c.inputSelect)).toEqual([
      'off',
      'off',
    ]);
    expect(initSession.mixer.channels.map((c) => c.inputSelect)).toEqual(['off', 'off']);

    const engine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    expect(engine.getFostexX15Extension().channels.map((c) => c.inputSelect)).toEqual([
      'off',
      'off',
    ]);
    expect(engine.getSnapshot().session.mixer.channels.map((c) => c.inputSelect)).toEqual([
      'off',
      'off',
    ]);

    await engine.createNewSession({ sampleRate: 48000, title: 'Nueva X-15' });
    expect(engine.getFostexX15Extension().channels.map((c) => c.inputSelect)).toEqual([
      'off',
      'off',
    ]);
    expect(engine.getSnapshot().session.mixer.channels.map((c) => c.inputSelect)).toEqual([
      'off',
      'off',
    ]);
    engine.dispose();

    render(React.createElement(App));
    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(switcher, { target: { value: 'fostex-x15' } });
    });
    await screen.findByTestId('fostex-x15-console-view');

    for (const ch of ['A', 'B'] as const) {
      expect(screen.getByTestId(`x15-ch-${ch}-input-off`).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByTestId(`x15-ch-${ch}-input-mic`).getAttribute('aria-pressed')).toBe('false');
      expect(screen.getByTestId(`x15-ch-${ch}-input-line`).getAttribute('aria-pressed')).toBe('false');
      expect(screen.getByTestId(`x15-ch-${ch}-input-remix`).getAttribute('aria-pressed')).toBe('false');
      expect(screen.getByTestId(`x15-ch-${ch}-off-banner`).textContent).toContain(`CANAL ${ch} OFF`);
    }

    // Cambiar individualmente Canal A y Canal B a MIC, LINE y REMIX desde OFF
    act(() => {
      fireEvent.click(screen.getByTestId('x15-ch-A-input-mic'));
    });
    expect(screen.getByTestId('x15-ch-A-input-mic').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('x15-ch-B-input-off').getAttribute('aria-pressed')).toBe('true');

    act(() => {
      fireEvent.click(screen.getByTestId('x15-ch-B-input-line'));
    });
    expect(screen.getByTestId('x15-ch-B-input-line').getAttribute('aria-pressed')).toBe('true');

    act(() => {
      fireEvent.click(screen.getByTestId('x15-ch-A-input-remix'));
    });
    expect(screen.getByTestId('x15-ch-A-input-remix').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('x15-ch-B-input-line').getAttribute('aria-pressed')).toBe('true');
  }, 30000);

  it('6. OFF silencia completamente el audio del canal y MIC/LINE/REMIX recuperan el comportamiento sin alterar ruteo', () => {
    const tape = new SparseTapeMedium(85.725, 0.047625, PROJECT_SAMPLE_RATE);
    const transport = new TransportEngine(
      85.725,
      FOSTEX_X15_CONFIG.transport,
      FOSTEX_X15_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_X15_HARDWARE_CONFIG.controls)
    );
    const sys = new FostexX15System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium: tape,
      transport,
    });

    // Estado inicial en OFF: silencia señales externas entrantes
    const nFrames = 1024;
    const toneA = new Float32Array(nFrames);
    const toneB = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      toneA[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE);
      toneB[i] = 0.2 * Math.sin((2 * Math.PI * 660 * i) / PROJECT_SAMPLE_RATE);
    }

    const initOut = sys.processBlock({ extInA: toneA, extInB: toneB }, nFrames);
    expect(measureRms(initOut.lineOutL)).toBe(0);
    expect(measureRms(initOut.lineOutR)).toBe(0);
    expect(measureRms(initOut.channelMeters[0])).toBe(0);
    expect(measureRms(initOut.channelMeters[1])).toBe(0);

    // Activar LINE en Canal A manteniendo Canal B en OFF -> solo suena L (Canal A)
    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'line', fader: 0.75 };
    sys.applySessionExtension(ext, true);
    const lineAOut = sys.processBlock({ extInA: toneA, extInB: toneB }, nFrames);
    expect(measureRms(lineAOut.lineOutL, 128)).toBeGreaterThan(0.02);
    expect(measureRms(lineAOut.lineOutR, 128)).toBe(0);

    // Activar MIC en Canal B -> ambos canales recuperan señal
    ext.channels[1] = { ...ext.channels[1], inputSelect: 'mic', trimDb: 20, fader: 0.75 };
    sys.applySessionExtension(ext, true);
    const micBOut = sys.processBlock({ extInA: toneA, extInB: toneB }, nFrames);
    expect(measureRms(micBOut.lineOutL, 128)).toBeGreaterThan(0.02);
    expect(measureRms(micBOut.lineOutR, 128)).toBeGreaterThan(0.05);

    // Volver Canal A a OFF -> Canal A vuelve a silenciarse totalmente mientras Canal B continúa activo
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'off' };
    sys.applySessionExtension(ext, true);
    const backOffA = sys.processBlock({ extInA: toneA, extInB: toneB }, nFrames);
    expect(measureRms(backOffA.lineOutL, 128)).toBeLessThan(1e-4);
    expect(measureRms(backOffA.lineOutR, 128)).toBeGreaterThan(0.05);

    // En REMIX recibe retorno de MONMIX cuando hay señal en cinta, y al pasar a OFF vuelve a silenciarlo
    const sr = PROJECT_SAMPLE_RATE;
    const baseSample = Math.floor(0.05 * (sr / 0.047625));
    for (let s = 0; s < 16384; s++) {
      tape.writeSample(2, baseSample + s, 0.25 * Math.sin((2 * Math.PI * 330 * s) / sr));
    }
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'remix', fader: 0.85 };
    ext.channels[1] = { ...ext.channels[1], inputSelect: 'off' };
    ext.monmix[2] = { trackNumber: 3, gain: 0.85, pan: -1 };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.055);
    transport.pressPlay();
    let remixOut = sys.processBlock({ extInA: null, extInB: null }, nFrames);
    for (let b = 0; b < 4; b++) {
      remixOut = sys.processBlock({ extInA: null, extInB: null }, nFrames);
    }
    expect(measureRms(remixOut.channelMeters[0], 128)).toBeGreaterThan(0.01);

    ext.channels[0] = { ...ext.channels[0], inputSelect: 'off' };
    sys.applySessionExtension(ext, true);
    const mutedRemixOut = sys.processBlock({ extInA: null, extInB: null }, nFrames);
    expect(measureRms(mutedRemixOut.channelMeters[0])).toBe(0);
  }, 30000);

  it('7. Sesiones guardadas y sesiones antiguas sin estado OFF conservan sus estados recuperables sin sobrescribirse', () => {
    // A. Sesión guardada con estados MIC / LINE (y REMIX / OFF) preserva exactamente sus valores al recargar
    const savedEngine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    savedEngine.updateFostexX15Extension((prev) => ({
      ...prev,
      channels: [
        { ...prev.channels[0], inputSelect: 'mic', trimDb: 26 },
        { ...prev.channels[1], inputSelect: 'remix' },
      ],
    }));
    const pkgJson = exportPortableSessionPackage(
      savedEngine.getSnapshot().session,
      savedEngine.getCassetteBundle()
    );
    const parsedPkg = parsePortableSessionPackage(pkgJson);

    const reopened = new AudioEngine();
    reopened.loadFullSession(parsedPkg.session, parsedPkg.cassette);
    expect(reopened.getFostexX15Extension().channels.map((c) => c.inputSelect)).toEqual([
      'mic',
      'remix',
    ]);
    expect(reopened.getSnapshot().session.mixer.channels.map((c) => c.inputSelect)).toEqual([
      'mic-line',
      'tape',
    ]);
    savedEngine.dispose();
    reopened.dispose();

    // B. Sesión antigua previa a la existencia de OFF con extensión X-15 conservando MIC y LINE
    const legacyWithExt = createInitialSessionForMachine({
      id: 'legacy-x15-ext',
      cassetteId: 'cas-legacy-1',
      machineId: 'fostex-x15',
    });
    legacyWithExt.machineExtensions!['fostex-x15']!.channels[0].inputSelect = 'line';
    legacyWithExt.machineExtensions!['fostex-x15']!.channels[1].inputSelect = 'mic';
    const normLegacyExt = normalizeLoadedSession(legacyWithExt);
    expect(normLegacyExt.machineExtensions?.['fostex-x15']?.channels.map((c) => c.inputSelect)).toEqual([
      'line',
      'mic',
    ]);

    // C. Sesión antigua de fostex-x15 sin machineExtensions['fostex-x15'] pero con estados recuperables en mixer.channels
    const legacyNoExt = createInitialSessionForMachine({
      id: 'legacy-x15-no-ext',
      cassetteId: 'cas-legacy-2',
      machineId: 'fostex-x15',
    });
    delete legacyNoExt.machineExtensions;
    legacyNoExt.mixer.channels[0].inputSelect = 'mic-line';
    legacyNoExt.mixer.channels[1].inputSelect = 'line';
    const normLegacyNoExt = normalizeLoadedSession(legacyNoExt);
    expect(normLegacyNoExt.machineExtensions?.['fostex-x15']?.channels.map((c) => c.inputSelect)).toEqual([
      'mic',
      'line',
    ]);

    const legacyEngine = new AudioEngine();
    legacyEngine.loadFullSession(legacyNoExt);
    expect(legacyEngine.getFostexX15Extension().channels.map((c) => c.inputSelect)).toEqual([
      'mic',
      'line',
    ]);
    legacyEngine.dispose();

    // D. Payload mínimo de fostex-x15 sin estado recuperable aplica OFF como inicialización nueva
    const minimalPayload = {
      id: 'fresh-minimal-x15',
      cassetteId: 'cas-minimal',
      machineId: 'fostex-x15' as const,
    } as Parameters<typeof normalizeLoadedSession>[0];
    const normMinimal = normalizeLoadedSession(minimalPayload);
    expect(normMinimal.machineExtensions?.['fostex-x15']?.channels.map((c) => c.inputSelect)).toEqual([
      'off',
      'off',
    ]);
    expect(normMinimal.mixer.channels.map((c) => c.inputSelect)).toEqual(['off', 'off']);
  }, 30000);

  it('8. Serialización portable preserva EQs intercambiables de entrada (±15 dB) y EQs opcionales de salida MONMIX 1–4', () => {
    const engine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    engine.updateFostexX15Extension((prev) => ({
      ...prev,
      channels: [
        {
          ...prev.channels[0],
          inputSelect: 'line',
          eqModelId: 'tascam-244',
          bassDb: -14.5,
          trebleDb: 15,
          eqLowMidFreqHz: 220,
          eqMidHighFreqHz: 4200,
        },
        prev.channels[1],
      ],
      monmix: [
        {
          trackNumber: 1,
          gain: 0.82,
          pan: -0.5,
          eqModelId: 'tascam-246',
          eqLowMidFreqHz: 180,
          eqLowMidGainDb: 6,
          eqMidHighFreqHz: 3400,
          eqMidHighGainDb: -8,
          eqHighFreqHz: 10000,
          eqHighGainDb: 4,
        },
        prev.monmix[1],
        prev.monmix[2],
        prev.monmix[3],
      ],
    }));

    const json = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(json);

    const restoredEngine = new AudioEngine();
    restoredEngine.loadFullSession(parsed.session, parsed.cassette);
    const restored = restoredEngine.getFostexX15Extension();

    expect(restored.channels[0].eqModelId).toBe('tascam-244');
    expect(restored.channels[0].bassDb).toBeCloseTo(-14.5, 4);
    expect(restored.channels[0].trebleDb).toBeCloseTo(15, 4);
    expect(restored.channels[0].eqLowMidFreqHz).toBe(220);
    expect(restored.channels[0].eqMidHighFreqHz).toBe(4200);

    expect(restored.monmix[0].eqModelId).toBe('tascam-246');
    expect(restored.monmix[0].eqLowMidGainDb).toBeCloseTo(6, 4);
    expect(restored.monmix[0].eqMidHighGainDb).toBeCloseTo(-8, 4);
    expect(restored.monmix[0].eqHighGainDb).toBeCloseTo(4, 4);
    expect(restored.monmix[1].eqModelId ?? 'none').toBe('none');

    engine.dispose();
    restoredEngine.dispose();
  }, 30000);

  it('9. UI Fostex X-15 muestra iconos carpeta en pistas 1–4, EQ intercambiables entrada/salida, inserciones mono, LED salida general sin máster ni envíos y timeline integrado', async () => {
    render(React.createElement(App));
    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(switcher, { target: { value: 'fostex-x15' } });
    });
    await screen.findByTestId('fostex-x15-console-view');

    // Iconos carpeta Windows en las 4 pistas (sin texto "Imp P1..4")
    for (const t of [1, 2, 3, 4] as const) {
      const folderBtn = screen.getByTestId(`x15-track-${t}-import-folder-btn`);
      expect(folderBtn.querySelector('[data-icon="windows-folder"]')).toBeTruthy();
      expect(screen.queryByText(`Imp P${t}`)).toBeNull();
    }

    // Sin envíos FX ni controles Master en el panel X-15
    const x15Panel = screen.getByTestId('fostex-x15-console-view');
    expect(screen.queryByTestId('master-led-meter-pre-btn')).toBeNull();
    expect(screen.queryByTestId('master-inserts-panel')).toBeNull();
    expect(x15Panel.textContent).not.toContain('FX A');
    expect(x15Panel.textContent).not.toContain('FX B');
    expect(x15Panel.textContent).not.toContain('ENVÍOS');

    // Sí tiene medidor LED general de salida y timeline compacto integrado
    const generalMeter = screen.getByTestId('x15-general-output-led-meter');
    expect(generalMeter.textContent).toContain('SALIDA L/R');
    expect(screen.getByTestId('x15-compact-timeline')).toBeTruthy();

    // EQ intercambiable pre-grabación en Canal A (cambiar a Tascam 244 paramétrico y a Bypass)
    const chAEqSelect = screen.getByTestId('x15-ch-A-eq-select') as HTMLSelectElement;
    act(() => {
      fireEvent.change(chAEqSelect, { target: { value: 'tascam-244' } });
    });
    expect(screen.getByTestId('x15-ch-A-parametric-eq')).toBeTruthy();

    act(() => {
      fireEvent.change(chAEqSelect, { target: { value: 'cutec-mr402' } });
    });
    expect(screen.getByTestId('x15-ch-A-eq-bypass')).toBeTruthy();

    // Slots EQ vacíos en salida MONMIX 1–4 por defecto y apertura dinámica al elegir un modelo + insert mono
    for (const t of [1, 2, 3, 4] as const) {
      expect(screen.getByTestId(`x15-monmix-track-${t}-eq-empty`)).toBeTruthy();
      expect(screen.getByTestId(`x15-monmix-track-${t}-insert-select`)).toBeTruthy();
    }
    const monmix1EqSelect = screen.getByTestId('x15-monmix-track-1-eq-select') as HTMLSelectElement;
    act(() => {
      fireEvent.change(monmix1EqSelect, { target: { value: 'teac-144' } });
    });
    expect(screen.queryByTestId('x15-monmix-track-1-eq-empty')).toBeNull();
  }, 30000);
});

