// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import {
  clearDemoStemsCache,
  generateDemoFourTrackSession,
  getDemoFourTrackDurationSeconds,
  getDemoStemsCacheSize,
} from '../../audio/demoStems';
import {
  AudioEngine,
  clearPrintedDemoCache,
  getDemoCacheStats,
} from '../../engine/AudioEngine';
import type { MachineId } from '../../machines/Machine';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TASCAM_246_HARDWARE_CONFIG } from '../../machines/tascam246/Tascam246Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createInitialSessionForMachine } from '../../session/Session';
import { CassetteSessionDialog } from '../../ui/dialogs/CassetteSessionDialog';

describe('OPTIMIZACIÓN 05 — Inicialización diferida de demos y contenido de referencia', () => {
  afterEach(() => {
    cleanup();
    clearPrintedDemoCache();
  });

  it('1. AudioEngine arranca sin sintetizar demos ni hidratar referencias y no genera demos al cambiar de máquina', () => {
    clearPrintedDemoCache();
    expect(getDemoCacheStats().printedEntries).toBe(0);
    expect(getDemoStemsCacheSize()).toBe(0);

    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const tape = engine.getTapeMedium();
    for (let ch = 0; ch < 4; ch++) {
      expect(tape.getAllocatedChunkCount(ch)).toBe(0);
    }
    expect(engine.getSnapshot().trackSignalActivity).toEqual([[], [], [], []]);
    expect(engine.getCaseContainer().getPermanentReferenceBundle()).toBeNull();
    expect(getDemoCacheStats().printedEntries).toBe(0);
    expect(getDemoStemsCacheSize()).toBe(0);

    // Cambiar por otras máquinas sin seedDemo no genera demos ni llena la caché
    for (const m of ['tascam-244', 'tascam-246', 'yamaha-mt44', 'fostex-250'] as const) {
      engine.selectMachine(m);
      const t = engine.getTapeMedium();
      for (let ch = 0; ch < 4; ch++) {
        expect(t.getAllocatedChunkCount(ch)).toBe(0);
      }
    }
    expect(getDemoCacheStats().printedEntries).toBe(0);
    expect(getDemoStemsCacheSize()).toBe(0);
    expect(engine.getCaseContainer().getPermanentReferenceBundle()).toBeNull();

    engine.dispose();
  });

  it('2. Carga demo bajo demanda, reutiliza caché impresa sin re-sintetizar stems, acota tamaño LRU y libera al disponer', async () => {
    clearPrintedDemoCache();
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });

    // Cargar demo explícitamente en TEAC 144
    engine.resetToDemoCassette();
    expect(engine.hasChannelRecordedAudio(0)).toBe(true);
    expect(engine.getSnapshot().trackSignalActivity[0].length).toBeGreaterThan(1);
    expect(getDemoCacheStats().printedEntries).toBe(1);
    expect(getDemoStemsCacheSize()).toBe(1);

    // Si los stems crudos se liberan, volver a cargar la misma demo reutiliza PRINTED_DEMO_CACHE sin re-sintetizar stems
    clearDemoStemsCache();
    expect(getDemoStemsCacheSize()).toBe(0);
    engine.insertNewBlankCassette({
      label: 'Blank',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    expect(engine.hasChannelRecordedAudio(0)).toBe(false);

    engine.resetToDemoCassette();
    expect(engine.hasChannelRecordedAudio(0)).toBe(true);
    expect(getDemoStemsCacheSize()).toBe(0);
    expect(getDemoCacheStats().printedEntries).toBe(1);

    // Cargar demos en múltiples máquinas respeta el límite máximo de PRINTED_DEMO_CACHE (2 entradas LRU)
    const machines: MachineId[] = ['tascam-244', 'fostex-250', 'yamaha-mt44', 'clarion-5500'];
    for (const m of machines) {
      engine.selectMachine(m, { seedDemo: true });
      expect(engine.hasChannelRecordedAudio(0)).toBe(true);
      expect(getDemoCacheStats().printedEntries).toBeLessThanOrEqual(
        getDemoCacheStats().maxPrintedEntries
      );
      expect(getDemoCacheStats().printedEntries).toBeLessThanOrEqual(2);
    }

    // DEMO_STEMS_CACHE también permanece acotada (máximo 1 entrada LRU)
    generateDemoFourTrackSession(44100);
    expect(getDemoStemsCacheSize()).toBe(1);
    generateDemoFourTrackSession(48000);
    expect(getDemoStemsCacheSize()).toBe(1);
    expect(getDemoFourTrackDurationSeconds(48000)).toBeCloseTo(808421 / 48000, 6);

    // Al disponer la última instancia, se liberan las cachés y referencias del contenedor
    const caseContainer = engine.getCaseContainer();
    engine.dispose();
    expect(getDemoCacheStats().activeEngineCount).toBe(0);
    expect(getDemoCacheStats().printedEntries).toBe(0);
    expect(getDemoStemsCacheSize()).toBe(0);
    expect(caseContainer.getPermanentReferenceBundle()).toBeNull();
  });

  it('3. App en CATE 144 no hidrata TASCAM 246 al iniciar y CassetteSessionDialog hidrata selectivamente', async () => {
    const hydrateSpy = vi.spyOn(AudioEngine.prototype, 'hydratePermanentReferenceFromLibrary');
    const createRefSpy = vi.spyOn(AudioEngine.prototype, 'createPermanentReferenceCassetteBundle');

    const prevIndexedDb = globalThis.indexedDB;
    // Simular entorno con indexedDB presente para verificar que App no dispara hydrate en arranque
    const mockIndexedDb = {
      open: vi.fn(),
    } as unknown as IDBFactory;
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: mockIndexedDb,
    });

    try {
      render(React.createElement(App));
      await screen.findByTestId('active-session-machine-label');
      expect(hydrateSpy).not.toHaveBeenCalled();
      expect(createRefSpy).not.toHaveBeenCalled();
    } finally {
      cleanup();
      hydrateSpy.mockRestore();
      createRefSpy.mockRestore();
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: prevIndexedDb,
      });
    }

    // CassetteSessionDialog abierto en CATE 144 o TASCAM 244 no sintetiza referencia TASCAM 246 automáticamente
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const getCanonicalSpy = vi.fn(() => engine.createPermanentReferenceCassetteBundle('tascam-246'));
    const snap244 = engine.getSnapshot();
    const sess244 = createInitialSessionForMachine({
      id: 'sess-dialog-check',
      cassetteId: snap244.cassette.id,
      machineId: 'tascam-244',
    });

    // Shim mínimo de indexedDB para verificar consulta sin generar referencia en TASCAM 244
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: undefined,
    });
    render(
      React.createElement(CassetteSessionDialog, {
        open: true,
        initialTab: 'cassettes',
        currentSession: sess244,
        currentCassette: snap244.cassette,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        getCurrentCassetteBundle: () => engine.getCassetteBundle(),
        getCanonicalPermanentReferenceBundle: getCanonicalSpy,
        exportCurrentCassetteJson: () => engine.exportPortableCassetteJson(),
        onClose: vi.fn(),
        onInsertNewBlankCassette: vi.fn(),
        onInsertCassetteBundle: vi.fn(),
        onLoadFullSession: vi.fn(),
        onResetToDemo: vi.fn(),
      })
    );
    expect(getCanonicalSpy).not.toHaveBeenCalled();
    expect(TEAC_144_HARDWARE_CONFIG.identity.machineId).toBe('teac-144');
    expect(TASCAM_246_HARDWARE_CONFIG.identity.machineId).toBe('tascam-246');
    engine.dispose();
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: prevIndexedDb,
    });
  });
});
