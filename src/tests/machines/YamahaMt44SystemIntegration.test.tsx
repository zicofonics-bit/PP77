// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
} from '../../machines/HardwareModuleCatalog';
import {
  formatChronologicalMachineMenuLabel,
  listRegisteredMachines,
} from '../../machines/MachineRegistry';
import { getDefaultParamsForProcessor } from '../../dsp/effects/UniversalProcessorCatalog';
import {
  createDefaultMm30SessionState,
  Mm30MixerUnit,
  Mm30SessionState,
} from '../../machines/yamahaMt44/Mm30MixerUnit';
import { YAMAHA_MT44_CAPABILITIES } from '../../machines/yamahaMt44/YamahaMt44HardwareConfig';
import { createDefaultPb44SessionState, Pb44SessionState } from '../../machines/yamahaMt44/Pb44PatchbayUnit';
import type { YamahaMt44SystemSessionExtension } from '../../machines/yamahaMt44/YamahaMt44Types';
import { MixerChannel } from '../../mixer/Channel';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createExternalStereoSupport } from '../../session/ExternalMixdown';
import { createDefaultYamahaMt44SystemSessionExtension } from '../../session/MachineSessionExtensions';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { createIdleTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import { YamahaRb30RackView } from '../../ui/yamahaMt44/YamahaRb30RackView';

afterEach(() => {
  cleanup();
});

function measureRms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / n);
}

describe('Etapas 6–9 — Integración Total Yamaha MT44 System (1983) en C.A.S.E., UI RB30 y Persistencia', () => {
  it('1. Registra los 8 portaestudios en orden cronológico (1979–1985) y expone PRE/TONE MM30 como módulos hardware intercambiables', () => {
    const machines = listRegisteredMachines();
    expect(machines.map((m) => m.machineId)).toEqual([
      'teac-144',
      'fostex-250',
      'tascam-244',
      'clarion-5500',
      'cutec-mr402',
      'fostex-x15',
      'yamaha-mt44',
      'tascam-246',
    ]);
    expect(machines.map((m) => m.releaseYear)).toEqual([1979, 1981, 1982, 1983, 1983, 1983, 1983, 1985]);
    expect(formatChronologicalMachineMenuLabel(machines[1])).toBe('FOXTEC 250 (1981)');
    expect(formatChronologicalMachineMenuLabel(machines[6])).toBe('MAHAYA MT44 (1983)');

    const preamps = listPreampHardwareModules();
    const eqs = listEqualizerHardwareModules();
    expect(preamps.some((p) => p.modelId === 'yamaha-mt44')).toBe(true);
    expect(eqs.some((e) => e.modelId === 'yamaha-mt44' && e.topology === 'single-band-high-shelf')).toBe(
      true
    );

    // Intercambio real de PRE y EQ del MM30 sobre un MixerChannel estándar de C.A.S.E.
    const ch = new MixerChannel(PROJECT_SAMPLE_RATE, {
      id: 1,
      preampModelId: 'yamaha-mt44',
      eqModelId: 'yamaha-mt44',
      inputSelect: 'mic-line',
      trimDb: 12,
      eqLowMidFreqHz: 10000,
      eqLowMidGainDb: 0,
      eqMidHighFreqHz: 10000,
      eqMidHighGainDb: 8,
      auxMode: 'off',
      auxGain: 0,
      auxPan: 0,
      fader: 0.7,
      pan: 0,
      busLAssign: 'off',
      busRAssign: 'off',
      tapeCueGain: 0,
      tapeCuePan: 0,
    });
    expect(ch.preamp.topology).toBe('yamaha-mm30-mic-line');
    expect(ch.eq.topology).toBe('single-band-high-shelf');
    const out = ch.processSample(0.05);
    expect(Number.isFinite(out.postEqFaderSample)).toBe(true);
  });

  it('2. Ejecuta grabación, reproducción, inserción FX universal en PB44 y renderizado WAV 24-bit offline a través de WorkletProcessorCore y AudioEngine', () => {
    const outbound: unknown[] = [];
    const core = new WorkletProcessorCore(
      PROJECT_SAMPLE_RATE,
      (msg) => outbound.push(msg),
      undefined,
      'yamaha-mt44'
    );

    const ext = createDefaultYamahaMt44SystemSessionExtension();
    ext.mt44.tracks[0].mode = 'rec';
    ext.mt44.tracks[0].dolbyMode = 'dolby-c';
    const mm30 = createDefaultMm30SessionState();
    mm30.channels[0].inputSource = 'mic-line';
    mm30.channels[0].trimDb = 0;
    mm30.channels[0].fader = 0.75;
    mm30.masterFader = 0.75;
    ext.mm30 = mm30 as unknown as Record<string, unknown>;

    core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });
    core.handleMessage({ type: 'record' });

    const blockSize = 128;
    const inTone = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // Grabar ~0.35 s de tono 1 kHz en pista 1 del MT44 vía MM30 -> PB44 -> MT44
    let phase = 0;
    const omega = (2 * Math.PI * 1000) / PROJECT_SAMPLE_RATE;
    for (let b = 0; b < 130; b++) {
      for (let i = 0; i < blockSize; i++) {
        inTone[i] = 0.1 * Math.sin(phase);
        phase += omega;
      }
      core.process([inTone, undefined, undefined, undefined], outL, outR, blockSize);
    }

    core.handleMessage({ type: 'stop' });

    // Rebobinar al inicio y reproducir desde cinta pasando por PB44 -> MM30 -> STEREO OUT
    core.handleMessage({
      type: 'restoreTransport',
      snapshot: {
        state: 'STOP',
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
        pitchFraction: 0,
        zeroReferenceMeters: 0,
      },
    });
    ext.mt44.tracks[0].mode = 'play';
    mm30.channels[0].inputSource = 'tape';
    ext.mm30 = mm30 as unknown as Record<string, unknown>;
    core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });
    core.handleMessage({ type: 'play' });

    const played = new Float32Array(blockSize * 40);
    for (let b = 0; b < 40; b++) {
      core.process([undefined, undefined, undefined, undefined], outL, outR, blockSize);
      played.set(outL, b * blockSize);
    }
    const rmsPlayed = measureRms(played, blockSize * 12);
    const errors = outbound.filter((m) => (m as { type?: string }).type === 'error');
    expect(errors).toEqual([]);
    expect(rmsPlayed).toBeGreaterThan(0.03);

    // Verificar mixdown WAV 24-bit offline desde AudioEngine en modo 'yamaha-mt44'
    const engine = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });
    const mix = engine.renderStereoMixdown('Yamaha MT44 Offline Test');
    expect(mix.wavBlob.size).toBeGreaterThan(44);
    expect(mix.externalSupport.sourceMachineId).toBe('yamaha-mt44');
    expect(mix.externalSupport.sampleRate).toBe(PROJECT_SAMPLE_RATE);
    engine.dispose();
  }, 25000);

  it('3. Persiste y restaura íntegramente MT44 + MM30 + BBD + PB44 en paquetes portables y aísla workspaces entre modelos', () => {
    const engine = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });

    engine.updateYamahaMt44Extension((prev) => {
      const mm30: Mm30SessionState = {
        ...createDefaultMm30SessionState(),
        graphicEqEnabled: true,
        graphicEqBandsDb: [4, 2, 0, -2, 1, 3, 5],
        echo: { enabled: true, time: 0.72, repeat: 0.65, level: 0.8 },
        masterFader: 0.82,
      };
      const pb44: Pb44SessionState = {
        ...createDefaultPb44SessionState(),
        mixerOutSelectors: ['tape-out', 'bus-l', 'bus-r', 'bus-l'],
        recAccessoryPatched: [true, false, false, false],
        replayAccessoryPatched: [false, true, false, false],
        patchCords: [{ id: 'c1', from: 'mm30-line-out-l', to: 'mt44-line-in-4' }],
      };
      const tracks = prev.mt44.tracks.map((t, i) =>
        i === 2 ? { ...t, mode: 'rec' as const, dolbyMode: 'dolby-b' as const, recLevel: 0.88 } : t
      ) as YamahaMt44SystemSessionExtension['mt44']['tracks'];

      return {
        schemaVersion: 1,
        mt44: {
          ...prev.mt44,
          hasReflectiveFoil: true,
          zeroReturnMode: 'play',
          requestedPitchFraction: 0.05,
          tracks,
        },
        mm30: mm30 as unknown as Record<string, unknown>,
        pb44: pb44 as unknown as Record<string, unknown>,
      };
    });

    // Cambiar a TASCAM 244 y volver a Yamaha MT44 -> estado intacto y aislado
    engine.selectMachine('tascam-244');
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('tascam-244');
    expect(engine.getSnapshot().session.machineExtensions?.['yamaha-mt44']).toBeUndefined();

    engine.selectMachine('yamaha-mt44');
    const restoredAfterSwitch = engine.getYamahaMt44Extension();
    expect(restoredAfterSwitch.mt44.zeroReturnMode).toBe('play');
    expect(restoredAfterSwitch.mt44.tracks[2].dolbyMode).toBe('dolby-b');

    // Exportar / Importar sesión portable
    const json = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(json);
    expect(parsed.session.machineId).toBe('yamaha-mt44');

    const fresh = new AudioEngine();
    fresh.loadFullSession(parsed.session, parsed.cassette);
    const extFresh = fresh.getYamahaMt44Extension();
    expect(extFresh.mt44.zeroReturnMode).toBe('play');
    expect(extFresh.mt44.requestedPitchFraction).toBeCloseTo(0.05, 5);
    expect(extFresh.mt44.tracks[2].dolbyMode).toBe('dolby-b');
    expect((extFresh.mm30 as unknown as Mm30SessionState).graphicEqBandsDb).toEqual([
      4, 2, 0, -2, 1, 3, 5,
    ]);
    expect((extFresh.mm30 as unknown as Mm30SessionState).echo.enabled).toBe(true);
    expect((extFresh.pb44 as unknown as Pb44SessionState).mixerOutSelectors).toEqual([
      'tape-out',
      'bus-l',
      'bus-r',
      'bus-l',
    ]);
    expect((extFresh.pb44 as unknown as Pb44SessionState).patchCords).toEqual([
      { id: 'c1', from: 'mm30-line-out-l', to: 'mt44-line-in-4' },
    ]);

    engine.dispose();
    fresh.dispose();
  }, 25000);

  it('4. Renderiza la interfaz modular Yamaha RB30 (MT44 + PB44 + MM30) y responde a controles clave', () => {
    let ext = createDefaultYamahaMt44SystemSessionExtension();
    const onUpdateExtension = vi.fn(
      (updater: (prev: YamahaMt44SystemSessionExtension) => YamahaMt44SystemSessionExtension) => {
        ext = updater(ext);
      }
    );

    const noop = vi.fn();
    const { rerender } = render(
      <YamahaRb30RackView
        extension={ext}
        transport={{
          state: 'STOP',
          positionMeters: 0,
          linearVelocityMetersPerSec: 0,
          headEngagement: 0,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        }}
        telemetry={createIdleTelemetrySnapshot(4)}
        onUpdateExtension={onUpdateExtension}
        onPlay={noop}
        onStop={noop}
        onPause={noop}
        onRecord={noop}
        onRecordReady={noop}
        onRewind={noop}
        onFastForward={noop}
        onZeroReturn={noop}
        onResetCounter={noop}
        onSetPitch={noop}
        onSetZeroReturnMode={noop}
        onSetPhonesLevel={noop}
      />
    );

    expect(screen.getByTestId('yamaha-rb30-rack')).toBeTruthy();
    expect(screen.getByTestId('yamaha-mt44-module')).toBeTruthy();
    expect(screen.getByTestId('yamaha-pb44-module')).toBeTruthy();
    expect(screen.getByTestId('yamaha-mm30-module')).toBeTruthy();

    // Alternar sensor óptico a STEREO CASSETTE
    fireEvent.click(screen.getByTestId('mt44-optical-sensor-toggle'));
    expect(ext.mt44.hasReflectiveFoil).toBe(false);

    // Seleccionar Dolby C en pista 1
    fireEvent.click(screen.getByTestId('mt44-track-1-dolby-c'));
    expect(ext.mt44.tracks[0].dolbyMode).toBe('dolby-c');

    // Cambiar PB44 pista 4 a BUS L
    fireEvent.click(screen.getByTestId('pb44-track-4-select-bus-l'));
    expect((ext.pb44 as unknown as Pb44SessionState).mixerOutSelectors[3]).toBe('bus-l');

    // Activar eco BBD MN3008 en MM30
    fireEvent.click(screen.getByTestId('mm30-bbd-toggle'));
    expect((ext.mm30 as unknown as Mm30SessionState).echo.enabled).toBe(true);

    // Re-render con el estado actualizado y comprobar que pista 3 está deshabilitada en modo Stereo Cassette
    rerender(
      <YamahaRb30RackView
        extension={ext}
        transport={{
          state: 'STOP',
          positionMeters: 0,
          linearVelocityMetersPerSec: 0,
          headEngagement: 0,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        }}
        telemetry={createIdleTelemetrySnapshot(4)}
        onUpdateExtension={onUpdateExtension}
        onPlay={noop}
        onStop={noop}
        onPause={noop}
        onRecord={noop}
        onRecordReady={noop}
        onRewind={noop}
        onFastForward={noop}
        onZeroReturn={noop}
        onResetCounter={noop}
        onSetPitch={noop}
        onSetZeroReturnMode={noop}
        onSetPhonesLevel={noop}
      />
    );
    expect((screen.getByTestId('mt44-track-3-mode') as HTMLButtonElement).disabled).toBe(true);
  });

  it('5. Permite conmutar PRE y EQ de cualquier modelo en los canales del MM30 con DSP real, persistencia y restauración de fábrica', () => {
    const measureMm30Gain400Hz = (mm30State: Mm30SessionState): number => {
      const unit = new Mm30MixerUnit(PROJECT_SAMPLE_RATE);
      unit.restoreSessionState(mm30State);
      const settle = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
      const measure = Math.floor(PROJECT_SAMPLE_RATE * 0.08);
      const amp = 0.04;
      let inSq = 0;
      let outSq = 0;
      for (let i = 0; i < settle + measure; i++) {
        const x = amp * Math.sin((2 * Math.PI * 400 * i) / PROJECT_SAMPLE_RATE);
        const y = unit.processSample({
          micLineIn: [x, 0, 0, 0],
          tapeIn: [0, 0, 0, 0],
          auxInL: 0,
          auxInR: 0,
        }).stereoOutL;
        if (i >= settle) {
          inSq += x * x;
          outSq += y * y;
        }
      }
      return (
        20 *
        Math.log10(
          Math.max(1e-12, Math.sqrt(outSq / measure)) / Math.max(1e-12, Math.sqrt(inSq / measure))
        )
      );
    };

    const baseState = createDefaultMm30SessionState();
    baseState.masterFader = 0.75;
    baseState.channels[0].inputSource = 'mic-line';
    baseState.channels[0].trimDb = 0;
    baseState.channels[0].fader = 0.75;
    baseState.channels[0].pan = 0;

    // 1) EQ fábrica MAHAYA MT44 (TONE 10 kHz @ 0 dB) vs CATE 144 Baxandall (+10 dB @ 100 Hz) vs CATSAM 244 Paramétrico (+15 dB @ 400 Hz)
    const gainFactory = measureMm30Gain400Hz(baseState);

    const baxState = createDefaultMm30SessionState();
    baxState.masterFader = 0.75;
    baxState.channels[0] = {
      ...baseState.channels[0],
      eqModelId: 'teac-144',
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 10,
      eqMidHighFreqHz: 10000,
      eqMidHighGainDb: 0,
    };
    const gainBax = measureMm30Gain400Hz(baxState);

    const paramState = createDefaultMm30SessionState();
    paramState.masterFader = 0.75;
    paramState.channels[0] = {
      ...baseState.channels[0],
      eqModelId: 'tascam-244',
      eqLowMidFreqHz: 400,
      eqLowMidGainDb: 15,
      eqMidHighFreqHz: 3000,
      eqMidHighGainDb: 0,
    };
    const gainParam = measureMm30Gain400Hz(paramState);

    expect(gainBax - gainFactory).toBeGreaterThan(2.0);
    expect(gainParam - gainBax).toBeGreaterThan(5.0);

    // 2) Persistencia y restauración a PRE/EQ de fábrica en AudioEngine
    const engine = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });
    engine.updateYamahaMt44Extension((prev) => {
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].preampModelId = 'fostex-250';
      mm30.channels[0].eqModelId = 'tascam-244';
      mm30.channels[0].eqLowMidFreqHz = 420;
      mm30.channels[0].eqLowMidGainDb = 11;
      return {
        ...prev,
        mm30: mm30 as unknown as Record<string, unknown>,
      };
    });

    const json = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(json);
    const fresh = new AudioEngine();
    fresh.loadFullSession(parsed.session, parsed.cassette);
    const loadedMm30 = fresh.getYamahaMt44Extension().mm30 as unknown as Mm30SessionState;
    expect(loadedMm30.channels[0].preampModelId).toBe('fostex-250');
    expect(loadedMm30.channels[0].eqModelId).toBe('tascam-244');
    expect(loadedMm30.channels[0].eqLowMidGainDb).toBe(11);

    fresh.restoreFactoryPreampAndEq();
    const restoredMm30 = fresh.getYamahaMt44Extension().mm30 as unknown as Mm30SessionState;
    expect(restoredMm30.channels[0].preampModelId).toBe('yamaha-mt44');
    expect(restoredMm30.channels[0].eqModelId).toBe('yamaha-mt44');

    engine.dispose();
    fresh.dispose();
  }, 25000);

  it('6. Procesa inserciones de canal (POST-PRE / POST-EQ), envíos FX A/B con retornos estéreo e insert Master L/R en yamaha-mt44', () => {
    const runProbe = (mutateGraph?: (graph: ReturnType<typeof createDefaultUniversalRoutingConfig>) => void, fader = 0.75) => {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'yamaha-mt44');
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].inputSource = 'mic-line';
      mm30.channels[0].trimDb = 0;
      mm30.channels[0].fader = fader;
      mm30.channels[0].pan = 0;
      mm30.masterFader = 0.75;
      ext.mm30 = mm30 as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });

      const graph = createDefaultUniversalRoutingConfig();
      if (mutateGraph) {
        mutateGraph(graph);
      }
      core.handleMessage({ type: 'universalRouting', config: graph, immediate: true });

      const blockSize = 128;
      const numBlocks = 36;
      const inBuf = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const capturedL = new Float32Array(blockSize * numBlocks);
      const capturedR = new Float32Array(blockSize * numBlocks);

      let phase = 0;
      const omega = (2 * Math.PI * 1000) / PROJECT_SAMPLE_RATE;
      for (let b = 0; b < numBlocks; b++) {
        for (let i = 0; i < blockSize; i++) {
          inBuf[i] = 0.08 * Math.sin(phase);
          phase += omega;
        }
        core.process([inBuf, undefined, undefined, undefined], outL, outR, blockSize);
        capturedL.set(outL, b * blockSize);
        capturedR.set(outR, b * blockSize);
      }

      return {
        rmsL: measureRms(capturedL, blockSize * 12),
        rmsR: measureRms(capturedR, blockSize * 12),
      };
    };

    // Baseline seco sin inserciones ni FX
    const dry = runProbe();
    expect(dry.rmsL).toBeGreaterThan(0.02);

    // 1) Insert POST-PRE mono (EHX LPB-1 booster al máximo -> sube claramente nivel)
    const withPostPreInsert = runProbe((graph) => {
      const slot = graph.processorSlots.find((s) => s.id === 'slot-ch1-access');
      if (slot) {
        slot.processorType = 'ehx-lpb1';
        slot.bypassed = false;
        slot.params = { ...getDefaultParamsForProcessor('ehx-lpb1'), boost: 0.9 };
      }
    });
    expect(withPostPreInsert.rmsL).toBeGreaterThan(dry.rmsL * 1.4);

    // 2) Insert POST-EQ mono (EHX LPB-1 en slot POST-EQ 1 -> también altera nivel real)
    const withPostEqInsert = runProbe((graph) => {
      const slot = graph.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1');
      if (slot) {
        slot.processorType = 'ehx-lpb1';
        slot.bypassed = false;
        slot.params = { ...getDefaultParamsForProcessor('ehx-lpb1'), boost: 0.85 };
      }
    });
    expect(withPostEqInsert.rmsL).toBeGreaterThan(dry.rmsL * 1.4);

    // 3) Envío FX A (ch-1 -> fx-bus-1) con reverb estéreo (yamaha-spx90) + retorno return-1
    const withFxASend = runProbe((graph) => {
      const fxSlot = graph.processorSlots.find((s) => s.id === 'slot-fx1-reverb');
      if (fxSlot) {
        fxSlot.processorType = 'yamaha-spx90';
        fxSlot.bypassed = false;
        fxSlot.params = { ...getDefaultParamsForProcessor('yamaha-spx90'), mix: 1.0 };
      }
      graph.connections.push({
        id: 'conn-send-ch1-fx1',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1.0, pan: 0, preFader: false, insertTap: 'post-fx2' },
      });
      const ret1 = graph.returns.find((r) => r.id === 'return-1');
      if (ret1) {
        ret1.mute = false;
        ret1.volume = 1.0;
      }
    });
    expect(Math.abs(withFxASend.rmsL - dry.rmsL) + Math.abs(withFxASend.rmsR - dry.rmsR)).toBeGreaterThan(0.005);

    // 4) Cadena de inserción Master L/R (slot-master-eq con parametric-bus-eq +12 dB alcanzando 1 kHz)
    const withMasterInsert = runProbe((graph) => {
      const m1 = graph.processorSlots.find((s) => s.id === 'slot-master-eq');
      if (m1) {
        m1.processorType = 'parametric-bus-eq';
        m1.bypassed = false;
        m1.params = {
          ...getDefaultParamsForProcessor('parametric-bus-eq'),
          lowFreqHz: 400,
          lowGainDb: 12,
          highFreqHz: 1500,
          highGainDb: 12,
          mix: 1,
        };
      }
    });
    expect(withMasterInsert.rmsL).toBeGreaterThan(dry.rmsL * 1.3);
  }, 25000);

  it('7. Renderiza y conecta los controles creativos universales en YamahaRb30RackView (PRE/EQ, inserts de canal, FX A/B y Master M1–M3)', () => {
    let ext = createDefaultYamahaMt44SystemSessionExtension();
    const onUpdateExtension = vi.fn(
      (updater: (prev: YamahaMt44SystemSessionExtension) => YamahaMt44SystemSessionExtension) => {
        ext = updater(ext);
      }
    );
    const onRestoreFactoryPreEq = vi.fn();
    const onSelectChannelSlotProcessor = vi.fn();
    const onChannelFxSendChange = vi.fn();
    const onChangeMasterFxProcessor = vi.fn();
    const onSelectMasterInsertProcessor = vi.fn();
    const noop = vi.fn();

    const makeProps = () => ({
      extension: ext,
      transport: {
        state: 'STOP' as const,
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
        pitchFraction: 0,
        zeroReferenceMeters: 0,
      },
      telemetry: createIdleTelemetrySnapshot(4),
      onUpdateExtension,
      onPlay: noop,
      onStop: noop,
      onPause: noop,
      onRecord: noop,
      onRecordReady: noop,
      onRewind: noop,
      onFastForward: noop,
      onZeroReturn: noop,
      onResetCounter: noop,
      onSetPitch: noop,
      onSetZeroReturnMode: noop,
      onSetPhonesLevel: noop,
      onRestoreFactoryPreEq,
      channelInputInsertSlots: [null, null, null, null],
      channelPostEqInsertSlots: [[], [], [], []],
      channelFxSendsA: [
        { gain: 0, insertTap: 'post-fx2' as const },
        { gain: 0, insertTap: 'post-fx2' as const },
        { gain: 0, insertTap: 'post-fx2' as const },
        { gain: 0, insertTap: 'post-fx2' as const },
      ],
      channelFxSendsB: [
        { gain: 0, insertTap: 'post-fx2' as const },
        { gain: 0, insertTap: 'post-fx2' as const },
        { gain: 0, insertTap: 'post-fx2' as const },
        { gain: 0, insertTap: 'post-fx2' as const },
      ],
      onSelectChannelSlotProcessor,
      onChannelFxSendChange,
      masterFxASlots: [
        { id: 'slot-fx1-reverb', label: 'FX A', processorType: 'bypass' as const, bypassed: false, params: {} },
      ],
      masterFxBSlots: [
        { id: 'slot-fx2-delay', label: 'FX B', processorType: 'bypass' as const, bypassed: false, params: {} },
      ],
      masterFxAReturn: {
        id: 'return-1' as const,
        label: 'FX A Return',
        sourceBusId: 'fx-bus-1' as const,
        destinationNodeId: 'master-bus',
        channelFormat: 'stereo' as const,
        insertSlotIds: [],
        volume: 0.75,
        pan: 0,
        mute: false,
        solo: false,
      },
      masterFxBReturn: {
        id: 'return-2' as const,
        label: 'FX B Return',
        sourceBusId: 'fx-bus-2' as const,
        destinationNodeId: 'master-bus',
        channelFormat: 'stereo' as const,
        insertSlotIds: [],
        volume: 0.75,
        pan: 0,
        mute: false,
        solo: false,
      },
      onChangeMasterFxProcessor,
      masterInsertSlots: [
        { id: 'slot-master-eq', label: 'M1', processorType: 'bypass' as const, bypassed: false, params: {} },
        { id: 'slot-master-sat', label: 'M2', processorType: 'bypass' as const, bypassed: false, params: {} },
        { id: 'slot-master-3', label: 'M3', processorType: 'bypass' as const, bypassed: false, params: {} },
      ],
      onSelectMasterInsertProcessor,
    });

    const { rerender } = render(<YamahaRb30RackView {...makeProps()} />);

    // 1) Conmutar PRE y EQ del canal 1 en el MM30
    fireEvent.change(screen.getByTestId('mm30-channel-1-preamp-select'), {
      target: { value: 'tascam-244' },
    });
    fireEvent.change(screen.getByTestId('mm30-channel-1-eq-select'), {
      target: { value: 'teac-144' },
    });
    const mm30After = ext.mm30 as unknown as Mm30SessionState;
    expect(mm30After.channels[0].preampModelId).toBe('tascam-244');
    expect(mm30After.channels[0].eqModelId).toBe('teac-144');

    // Re-render para verificar que aparece el botón "PRE/EQ fábrica"
    rerender(<YamahaRb30RackView {...makeProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /Restaurar módulos PRE y EQ originales/i }));
    expect(onRestoreFactoryPreEq).toHaveBeenCalledTimes(1);

    // 2) Inserts individuales de canal (Post-PRE + Post-EQ 1 & 2) y tap de envío FX A
    fireEvent.change(screen.getByTestId('channel-1-insert-select'), {
      target: { value: 'proco-rat' },
    });
    expect(onSelectChannelSlotProcessor).toHaveBeenCalledWith(0, 'slot-ch1-access', 'proco-rat');

    fireEvent.change(screen.getByTestId('channel-1-posteq-1-select'), {
      target: { value: 'ehx-lpb1' },
    });
    expect(onSelectChannelSlotProcessor).toHaveBeenCalledWith(0, 'slot-ch1-posteq-1', 'ehx-lpb1');

    fireEvent.change(screen.getByTestId('channel-1-fxa-tap-select'), {
      target: { value: 'pre-insert' },
    });
    expect(onChannelFxSendChange).toHaveBeenCalledWith(0, 'fx-bus-1', { insertTap: 'pre-insert' });

    // 3) Franja Master FX A/B + Cadena de inserción Master L/R (M1–M3)
    expect(screen.getByTestId('yamaha-creative-master-fx-strip')).toBeTruthy();
    fireEvent.change(screen.getByTestId('master-fxa-select'), {
      target: { value: 'yamaha-spx90' },
    });
    expect(onChangeMasterFxProcessor).toHaveBeenCalledWith('fx-bus-1', 'yamaha-spx90');

    fireEvent.change(screen.getByTestId('master-slot-0-select'), {
      target: { value: 'parametric-bus-eq' },
    });
    expect(onSelectMasterInsertProcessor).toHaveBeenCalledWith('slot-master-eq', 'parametric-bus-eq');
  });

  it('8. Medidores LED de entrada por canal y medidor LED Master PRE/POST fader en MAHAYA MT44 (DSP + UI)', () => {
    // 1) UI en YamahaRb30RackView: los 4 medidores LED INPUT de canal + medidor Master con selector PRE/POST
    const tel = createIdleTelemetrySnapshot(4);
    tel.channelMeters[0].input = { instant: 1.6, vu: 1.2, peak: 1.6, clip: false };
    tel.masterPreFaderMeters = [
      { instant: 2.2, vu: 1.9, peak: 2.2, clip: false },
      { instant: 1.9, vu: 1.6, peak: 1.9, clip: false },
    ];
    // Post-fader silenciado (Master fader a 0)
    tel.masterMeters = [
      { instant: 0, vu: 0, peak: 0, clip: false },
      { instant: 0, vu: 0, peak: 0, clip: false },
    ];

    const noop = vi.fn();
    render(
      <YamahaRb30RackView
        extension={createDefaultYamahaMt44SystemSessionExtension()}
        transport={{
          state: 'STOP',
          positionMeters: 0,
          linearVelocityMetersPerSec: 0,
          headEngagement: 0,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        }}
        telemetry={tel}
        onUpdateExtension={noop}
        onPlay={noop}
        onStop={noop}
        onPause={noop}
        onRecord={noop}
        onRecordReady={noop}
        onRewind={noop}
        onFastForward={noop}
        onZeroReturn={noop}
        onResetCounter={noop}
        onSetPitch={noop}
        onSetZeroReturnMode={noop}
        onSetPhonesLevel={noop}
      />
    );

    // Sin medidores LED individuales en cada canal; se conserva el medidor Master PRE/POST
    expect(screen.queryByTestId('channel-1-input-led-meter')).toBeNull();
    expect(screen.queryByTestId('channel-2-input-led-meter')).toBeNull();
    expect(screen.queryByTestId('channel-3-input-led-meter')).toBeNull();
    expect(screen.queryByTestId('channel-4-input-led-meter')).toBeNull();

    // Master LED comienza en POST L/R (apagado porque masterMeters es 0) y conmuta a PRE L/R (encendido)
    const masterMeter = screen.getByTestId('master-post-fader-led-meter');
    expect(masterMeter.getAttribute('data-meter-mode')).toBe('post');
    expect(masterMeter.textContent).toContain('POST L/R');
    expect(masterMeter.querySelectorAll('[data-lit="true"]').length).toBe(0);

    fireEvent.click(screen.getByTestId('master-led-meter-pre-btn'));
    expect(masterMeter.getAttribute('data-meter-mode')).toBe('pre');
    expect(masterMeter.textContent).toContain('PRE L/R');
    expect(masterMeter.querySelectorAll('[data-lit="true"]').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId('master-led-meter-post-btn'));
    expect(masterMeter.getAttribute('data-meter-mode')).toBe('post');
    expect(masterMeter.querySelectorAll('[data-lit="true"]').length).toBe(0);

    // 2) DSP real en WorkletProcessorCore ('yamaha-mt44'):
    // - INPUT de canal mide la señal tras PRE/TRIM independientemente de FADER=0 o MUTE
    // - MASTER PRE permanece activo cuando MASTER FADER = 0, mientras MASTER POST cae a 0
    let latestTel = createIdleTelemetrySnapshot(4);
    const core = new WorkletProcessorCore(
      PROJECT_SAMPLE_RATE,
      (msg) => {
        if (msg.type === 'telemetry') latestTel = msg.telemetry;
      },
      undefined,
      'yamaha-mt44'
    );

    const runMt44Probe = (opts: { ch1Fader: number; ch1Mute: boolean; masterFader: number }) => {
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].inputSource = 'mic-line';
      mm30.channels[0].trimDb = 12;
      mm30.channels[0].fader = opts.ch1Fader;
      mm30.channels[0].mute = opts.ch1Mute;
      mm30.channels[0].pan = 0;
      mm30.masterFader = opts.masterFader;
      ext.mm30 = mm30 as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });

      const bs = 256;
      const in1 = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      for (let b = 0; b < 35; b++) {
        for (let i = 0; i < bs; i++) {
          in1[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
        }
        core.process([in1, undefined, undefined, undefined], outL, outR, bs);
      }
      return latestTel;
    };

    // Caso A: canal abierto y Master fader abierto -> INPUT, PRE y POST activos
    const openTel = runMt44Probe({ ch1Fader: 0.75, ch1Mute: false, masterFader: 0.75 });
    expect(openTel.channelMeters[0].input.instant).toBeGreaterThan(0.5);
    expect(openTel.masterPreFaderMeters[0].instant).toBeGreaterThan(0.2);
    expect(openTel.masterMeters[0].instant).toBeGreaterThan(0.2);

    // Caso B: Master Fader a 0 -> POST cae a < 0.001, PRE sigue activo, INPUT sigue activo
    const masterZeroTel = runMt44Probe({ ch1Fader: 0.75, ch1Mute: false, masterFader: 0 });
    expect(masterZeroTel.channelMeters[0].input.instant).toBeGreaterThan(0.5);
    expect(masterZeroTel.masterPreFaderMeters[0].instant).toBeGreaterThan(0.2);
    expect(masterZeroTel.masterMeters[0].instant).toBeLessThan(0.001);
    expect(masterZeroTel.masterMeters[1].instant).toBeLessThan(0.001);

    // Caso C: Canal fader a 0 y muteado -> INPUT del canal sigue midiendo la señal entrante
    const chMutedTel = runMt44Probe({ ch1Fader: 0, ch1Mute: true, masterFader: 0.75 });
    expect(chMutedTel.channelMeters[0].input.instant).toBeGreaterThan(0.5);
    expect(chMutedTel.masterPreFaderMeters[0].instant).toBeLessThan(0.005);
  });

  it('9. Renderiza la línea visual de transporte con ajustes de loop y pistas en MAHAYA MT44 dentro de <App />', async () => {
    render(<App />);
    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(switcher, { target: { value: 'yamaha-mt44' } });
    });

    expect(screen.getByTestId('yamaha-rb30-rack')).toBeTruthy();
    expect(screen.getByTestId('tape-timeline-panel')).toBeTruthy();
    expect(screen.getByTestId('transport-loop-btn')).toBeTruthy();
    expect(screen.getByTestId('timeline-set-in-btn')).toBeTruthy();
    expect(screen.getByTestId('timeline-set-out-btn')).toBeTruthy();
    expect(screen.getByTestId('timeline-playhead')).toBeTruthy();
    expect(screen.getByTestId('timeline-track-1')).toBeTruthy();
    expect(screen.getByTestId('timeline-track-4')).toBeTruthy();
  }, 25000);

  it('10. Aplica encoder Dolby B/C (NE652) y etapa magnética MT44 en demo seed, importación Float32 y re-grabación estéreo offline', () => {
    const engine = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });
    engine.resetToDemoCassette();

    // 1) Demo cassette: preserva pistas con audio real y regiones registradas en MT44
    const demoRegionsT1 = engine.getSnapshot().session.tracks[0].recordings;
    expect(demoRegionsT1.length).toBeGreaterThan(0);
    expect(engine.getYamahaMt44Extension().mt44.tracks[0].recordedRegions.length).toBe(
      demoRegionsT1.length
    );

    // 2) Importación Float32 con Dolby C en pista 2 imprime audio pre-acentuado (HF boost) vs modo OFF
    const len = Math.floor(PROJECT_SAMPLE_RATE * 0.25);
    const quietHigh = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      quietHigh[i] = 0.04 * Math.sin((2 * Math.PI * 5000 * i) / PROJECT_SAMPLE_RATE);
    }

    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: {
        ...prev.mt44,
        tracks: prev.mt44.tracks.map((tr, idx) =>
          idx === 1 ? { ...tr, dolbyMode: 'off' as const } : idx === 2 ? { ...tr, dolbyMode: 'dolby-c' as const } : tr
        ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
      },
    }));

    engine.importFloat32ToTrack(1, quietHigh, PROJECT_SAMPLE_RATE, 'T2 Off');
    engine.importFloat32ToTrack(2, quietHigh, PROJECT_SAMPLE_RATE, 'T3 Dolby C');

    const snapAfterImport = engine.getSnapshot();
    expect(snapAfterImport.session.tracks[1].recordings[0].nrMode).toBe('off');
    expect(snapAfterImport.session.tracks[2].recordings[0].nrMode).toBe('dolby-c');

    // Al leer el tape bruto en T3 (Dolby C encoded) el nivel HF impreso supera claramente a T2 (OFF)
    const rawOff = new Float32Array(len);
    const rawDolbyC = new Float32Array(len);
    (engine as unknown as { tape: { readBlock: (t: number, s: number, d: Float32Array, n: number) => void } }).tape.readBlock(1, 0, rawOff, len);
    (engine as unknown as { tape: { readBlock: (t: number, s: number, d: Float32Array, n: number) => void } }).tape.readBlock(2, 0, rawDolbyC, len);
    expect(measureRms(rawDolbyC, Math.floor(len * 0.3))).toBeGreaterThan(
      measureRms(rawOff, Math.floor(len * 0.3)) * 1.4
    );

    // 3) Re-grabación externa estéreo hacia pistas 3-4 preserva nrMode Dolby B/C en ambas pistas
    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: {
        ...prev.mt44,
        tracks: prev.mt44.tracks.map((tr, idx) =>
          idx >= 2 ? { ...tr, dolbyMode: 'dolby-b' as const } : tr
        ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
      },
    }));
    const extLen = Math.floor(PROJECT_SAMPLE_RATE * 0.2);
    const toneL = new Float32Array(extLen);
    const toneR = new Float32Array(extLen);
    for (let i = 0; i < extLen; i++) {
      toneL[i] = 0.2 * Math.sin((2 * Math.PI * 600 * i) / PROJECT_SAMPLE_RATE);
      toneR[i] = 0.2 * Math.sin((2 * Math.PI * 900 * i) / PROJECT_SAMPLE_RATE);
    }
    const resExt = engine.importExternalMixdownToTrackPair(
      createExternalStereoSupport({
        id: 'ext-yamaha-1',
        title: 'Ext Stereo',
        deviceUsed: 'Yamaha MT44',
        sourceMachineId: 'yamaha-mt44',
        sourceCassetteId: engine.getSnapshot().cassette.id,
        sampleRate: PROJECT_SAMPLE_RATE,
        left: toneL,
        right: toneR,
      }),
      '3-4'
    );
    expect(resExt.tracksWritten).toEqual([3, 4]);
    expect(engine.getSnapshot().session.tracks[2].recordings[0].nrMode).toBe('dolby-b');
    expect(engine.getSnapshot().session.tracks[3].recordings[0].nrMode).toBe('dolby-b');

    engine.dispose();
  }, 25000);

  it('11. Cablea PHONES LEVEL, sensor óptico en RecordingEngine, preservación 4-ch y punch-in en caliente en yamaha-mt44', async () => {
    // 1) PHONES LEVEL sincronizado en AudioEngine <-> mm30/mt44 y activo en WorkletProcessorCore
    const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    let workletCore: WorkletProcessorCore | null = null;
    const engine = new AudioEngine(undefined, {
      machineId: 'yamaha-mt44',
      createAudioContext: () =>
        ({
          sampleRate: PROJECT_SAMPLE_RATE,
          state: 'running' as AudioContextState,
          destination: mockNode(),
          audioWorklet: { addModule: vi.fn(async () => {}) },
          resume: vi.fn(async () => {}),
          close: vi.fn(async () => {}),
          createChannelMerger: vi.fn(() => mockNode()),
          createGain: vi.fn(() => mockNode()),
          createScriptProcessor: vi.fn(() => ({ ...mockNode(), onaudioprocess: null })),
        }) as unknown as AudioContext,
      createWorkletNode: () => {
        const node = {
          port: {
            onmessage: null as ((ev: MessageEvent) => void) | null,
            postMessage: (data: unknown) => workletCore?.handleMessage(data),
          },
          onprocessorerror: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        workletCore = new WorkletProcessorCore(
          PROJECT_SAMPLE_RATE,
          (outbound) => node.port.onmessage?.({ data: outbound } as MessageEvent),
          undefined,
          'yamaha-mt44'
        );
        return node as unknown as AudioWorkletNode;
      },
      workletModuleUrl: '/mock/yamaha-worklet.js',
    });
    expect(engine.getSnapshot().phonesLevel).toBe(0);
    engine.setPhonesLevel(0.72);
    const extPhones = engine.getYamahaMt44Extension();
    expect((extPhones.mm30 as unknown as Mm30SessionState).phonesLevel).toBeCloseTo(0.72, 4);
    expect(extPhones.mt44.phonesLevel).toBeCloseTo(0.72, 4);

    // En modo cuatro canales de Yamaha no fuerza borrado destructivo previo de las 4 pistas al grabar pista 1
    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: {
        ...prev.mt44,
        tracks: prev.mt44.tracks.map((tr, i) =>
          i === 0 ? { ...tr, mode: 'rec' as const } : { ...tr, mode: 'play' as const }
        ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
      },
    }));
    const validCheck = engine.recordingEngine.validateStartRecording(
      engine.getSnapshot().session,
      4,
      false
    );
    expect(validCheck.allowed).toBe(true);
    expect(validCheck.requiresDestructiveConfirmation).toBe(false);

    // Con sensor óptico en cassette estéreo (sin lámina), bloquea grabación en pistas 3-4
    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: {
        ...prev.mt44,
        hasReflectiveFoil: false,
        tracks: prev.mt44.tracks.map((tr, i) =>
          i === 2 ? { ...tr, mode: 'rec' as const } : { ...tr, mode: 'play' as const }
        ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
      },
    }));
    const foilBlocked = engine.recordingEngine.validateStartRecording(
      {
        ...engine.getSnapshot().session,
        mixer: {
          ...engine.getSnapshot().session.mixer,
          channels: engine.getSnapshot().session.mixer.channels.map((ch, i) =>
            i === 2 ? { ...ch, recArmed: true } : { ...ch, recArmed: false }
          ),
        },
      },
      4,
      true
    );
    expect(foilBlocked.allowed).toBe(false);

    // 2) Verificación DSP de PHONES LEVEL en WorkletProcessorCore (cue/remix y silencio en phonesLevel = 0)
    const measurePhonesOut = (phonesLevel: number, monitoringMode: 'cue' | 'remix') => {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'yamaha-mt44');
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].inputSource = 'mic-line';
      mm30.channels[0].fader = 0.75;
      mm30.masterFader = monitoringMode === 'remix' ? 0.75 : 0; // En CUE aísla salida MT44 PHONES; en REMIX valida MM30 PHONES
      mm30.phonesLevel = phonesLevel;
      ext.mt44.phonesLevel = phonesLevel;
      if (monitoringMode === 'cue') {
        ext.mt44.tracks[0].mode = 'rec'; // MT44 PHONES monitorea pistas armadas en REC o cinta en reproducción
      }
      ext.mm30 = mm30 as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'monitoring', value: monitoringMode });
      core.handleMessage({ type: 'phonesLevel', value: phonesLevel, immediate: true });
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });

      const bs = 256;
      const inBuf = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      const collected = new Float32Array(bs * 20);
      for (let b = 0; b < 20; b++) {
        for (let i = 0; i < bs; i++) {
          inBuf[i] = 0.12 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
        }
        core.process([inBuf, undefined, undefined, undefined], outL, outR, bs);
        collected.set(outL, b * bs);
      }
      return measureRms(collected, bs * 8);
    };

    expect(measurePhonesOut(0, 'cue')).toBeLessThan(1e-5);
    const phonesCueMid = measurePhonesOut(0.4, 'cue');
    const phonesCueHigh = measurePhonesOut(0.9, 'cue');
    const phonesRemixMid = measurePhonesOut(0.4, 'remix');
    const phonesRemixHigh = measurePhonesOut(0.9, 'remix');
    expect(phonesCueMid).toBeGreaterThan(0.01);
    expect(phonesCueHigh).toBeGreaterThan(phonesCueMid * 1.6);
    expect(phonesRemixMid).toBeGreaterThan(0.01);
    expect(phonesRemixHigh).toBeGreaterThan(phonesRemixMid * 1.6);

    // 3) Hot punch-in/out en AudioEngine registra transición y nueva región al desarmar
    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: {
        ...prev.mt44,
        hasReflectiveFoil: true,
        tracks: prev.mt44.tracks.map((tr) => ({ ...tr, mode: 'play' as const })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
      },
    }));
    const prevRegCount = engine.getSnapshot().session.tracks[0].recordings.length;
    engine.seekToMeters(0.2);
    await engine.play();

    const pumpWorkletBlocks = (blocks: number) => {
      const bs = 128;
      const inBuf = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      for (let b = 0; b < blocks; b++) {
        for (let i = 0; i < bs; i++) {
          inBuf[i] = 0.15 * Math.sin((2 * Math.PI * 500 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
        }
        workletCore?.process([inBuf, undefined, undefined, undefined], outL, outR, bs);
      }
    };

    pumpWorkletBlocks(220);
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');

    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: {
        ...prev.mt44,
        tracks: prev.mt44.tracks.map((tr, i) =>
          i === 0 ? { ...tr, mode: 'rec' as const } : tr
        ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
      },
    }));
    expect(engine.getSnapshot().session.transport.state).toBe('RECORD');

    pumpWorkletBlocks(220);
    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: {
        ...prev.mt44,
        tracks: prev.mt44.tracks.map((tr, i) =>
          i === 0 ? { ...tr, mode: 'play' as const } : tr
        ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
      },
    }));
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    expect(engine.getSnapshot().session.tracks[0].recordings.length).toBeGreaterThan(prevRegCount);

    engine.dispose();
  }, 25000);

  it('12. Ejecuta rutas PB44, inserciones de canal/máquina, subgrupo a pista de grabación y toma pre-fader/pre-insert real', () => {
    const runWorkletProbe = (
      setup: (ctx: {
        ext: YamahaMt44SystemSessionExtension;
        mm30: Mm30SessionState;
        pb44: Pb44SessionState;
        graph: ReturnType<typeof createDefaultUniversalRoutingConfig>;
      }) => void,
      recordFirst = false
    ) => {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'yamaha-mt44');
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = createDefaultMm30SessionState();
      const pb44 = createDefaultPb44SessionState();
      mm30.channels[0].inputSource = 'mic-line';
      mm30.channels[0].fader = 0.75;
      mm30.channels[0].pan = 0;
      mm30.masterFader = 0.75;
      const graph = createDefaultUniversalRoutingConfig(YAMAHA_MT44_CAPABILITIES);
      setup({ ext, mm30, pb44, graph });
      ext.mm30 = mm30 as unknown as Record<string, unknown>;
      ext.pb44 = pb44 as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });
      core.handleMessage({ type: 'universalRouting', config: graph, immediate: true });

      const bs = 256;
      const inBuf = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      const capturedL = new Float32Array(bs * 28);
      const capturedR = new Float32Array(bs * 28);

      if (recordFirst) {
        core.handleMessage({ type: 'record' });
        for (let b = 0; b < 28; b++) {
          for (let i = 0; i < bs; i++) {
            inBuf[i] = 0.08 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
          }
          core.process([inBuf, undefined, undefined, undefined], outL, outR, bs);
        }
        core.handleMessage({ type: 'stop' });
        core.handleMessage({
          type: 'restoreTransport',
          snapshot: {
            state: 'STOP',
            positionMeters: 0,
            linearVelocityMetersPerSec: 0,
            headEngagement: 0,
            pitchFraction: 0,
            zeroReferenceMeters: 0,
          },
        });
        ext.mt44.tracks = ext.mt44.tracks.map((tr) => ({
          ...tr,
          mode: 'play' as const,
        })) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
        mm30.channels[0].inputSource = 'off';
        mm30.channels[1].inputSource = 'tape';
        mm30.channels[1].fader = 0.75;
        ext.mm30 = mm30 as unknown as Record<string, unknown>;
        core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });
        core.handleMessage({ type: 'play' });
      }

      for (let b = 0; b < 28; b++) {
        for (let i = 0; i < bs; i++) {
          inBuf[i] = recordFirst
            ? 0
            : 0.08 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
        }
        core.process([inBuf, undefined, undefined, undefined], outL, outR, bs);
        capturedL.set(outL, b * bs);
        capturedR.set(outR, b * bs);
      }

      return {
        rmsL: measureRms(capturedL, bs * 10),
        rmsR: measureRms(capturedR, bs * 10),
      };
    };

    const dry = runWorkletProbe(() => {});

    // 1) Puntos declarados de inserción: ch-1:pre-fader y machine-aux-bus:aux-bus
    const addBoostSlot = (
      graph: ReturnType<typeof createDefaultUniversalRoutingConfig>,
      slotId: string,
      targetPoint: string
    ) => {
      graph.processorSlots.push({
        id: slotId,
        label: slotId,
        processorType: 'ehx-lpb1',
        bypassed: false,
        params: { ...getDefaultParamsForProcessor('ehx-lpb1'), boost: 0.9 },
      });
      graph.connections.push({
        id: `conn-${slotId}`,
        type: 'insert',
        sourceNodeId: targetPoint,
        destinationNodeId: targetPoint,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [slotId],
      });
    };

    const withPreFaderInsert = runWorkletProbe(({ graph }) => {
      addBoostSlot(graph, 'slot-ch1-prefader-test', 'ch-1:pre-fader');
    });
    expect(withPreFaderInsert.rmsL).toBeGreaterThan(dry.rmsL * 1.4);

    // 2) Toma real pre-fader/pre-insert en FX A: con pre-insert, un insert POST-PRE o EQ de +10 dB NO altera el envío húmedo
    const measureFxReturnWithTap = (withPostPreBoost: boolean) =>
      runWorkletProbe(({ mm30, graph }) => {
        mm30.channels[0].fader = 0; // fader 0: solo suena el retorno FX si el envío es pre-fader/pre-insert
        mm30.channels[0].toneDb = withPostPreBoost ? 10 : 0;
        if (withPostPreBoost) {
          const acc = graph.processorSlots.find((s) => s.id === 'slot-ch1-access');
          if (acc) {
            acc.processorType = 'ehx-lpb1';
            acc.bypassed = false;
            acc.params = { ...getDefaultParamsForProcessor('ehx-lpb1'), boost: 0.9 };
          }
        }
        const fxSlot = graph.processorSlots.find((s) => s.id === 'slot-fx1-reverb');
        if (fxSlot) {
          fxSlot.processorType = 'yamaha-spx90';
          fxSlot.bypassed = false;
          fxSlot.params = { ...getDefaultParamsForProcessor('yamaha-spx90'), mix: 1.0 };
        }
        graph.connections.push({
          id: 'conn-tap-pre-insert',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1.0, pan: 0, preFader: true, insertTap: 'pre-insert' },
        });
        const ret1 = graph.returns.find((r) => r.id === 'return-1');
        if (ret1) {
          ret1.mute = false;
          ret1.volume = 1.0;
        }
      });

    const preInsertDry = measureFxReturnWithTap(false);
    const preInsertWithPostBoost = measureFxReturnWithTap(true);
    expect(preInsertDry.rmsL).toBeGreaterThan(0.01);
    expect(
      Math.abs(preInsertWithPostBoost.rmsL - preInsertDry.rmsL) / Math.max(1e-6, preInsertDry.rmsL)
    ).toBeLessThan(0.03);

    // 3) Subgrupo asignado a pista de grabación 2 (`assignToRecordTrack = 2`) graba realmente en pista 2
    const subToTrack2 = runWorkletProbe(({ ext, pb44, graph }) => {
      // Silenciar entrada directa PB44 a pista 2 y rutear CH1 -> subgroup-1 -> Record Track 2
      pb44.mixerOutSelectors = ['off', 'off', 'off', 'off'] as unknown as Pb44SessionState['mixerOutSelectors'];
      ext.mt44.tracks[1].mode = 'rec';
      const sub = graph.buses.find((b) => b.id === 'subgroup-1');
      if (sub) {
        sub.assignToRecordTrack = 2;
      }
      graph.connections.push({
        id: 'conn-ch1-sub1',
        type: 'bus',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'subgroup-1',
        signalType: 'bus-sum',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1.0, pan: 0, preFader: false, insertTap: 'post-fx2' },
      });
    }, true);
    expect(subToTrack2.rmsL).toBeGreaterThan(0.015);
  }, 25000);

  it('13. Respeta orden Master Fader tras FX/Subgrupos, coherencia de Mute y printChannelInsertsToRecord=false en yamaha-mt44', () => {
    // 1) Master Fader = 0 debe silenciar también return-1 y subgroup-1 en STEREO OUT
    const probeReturnWithMaster = (masterFader: number) => {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'yamaha-mt44');
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].inputSource = 'mic-line';
      mm30.channels[0].fader = 0; // solo enviamos por FX A (pre-fader)
      mm30.masterFader = masterFader;
      ext.mm30 = mm30 as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });

      const graph = createDefaultUniversalRoutingConfig(YAMAHA_MT44_CAPABILITIES);
      const fxSlot = graph.processorSlots.find((s) => s.id === 'slot-fx1-reverb');
      if (fxSlot) {
        fxSlot.processorType = 'yamaha-spx90';
        fxSlot.bypassed = false;
        fxSlot.params = { ...getDefaultParamsForProcessor('yamaha-spx90'), mix: 1.0 };
      }
      graph.connections.push({
        id: 'conn-fx1-master-order',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1.0, pan: 0, preFader: true, insertTap: 'post-fx2' },
      });
      const ret1 = graph.returns.find((r) => r.id === 'return-1');
      if (ret1) {
        ret1.mute = false;
        ret1.volume = 1.0;
      }
      core.handleMessage({ type: 'universalRouting', config: graph, immediate: true });

      const bs = 256;
      const inBuf = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      const cap = new Float32Array(bs * 24);
      for (let b = 0; b < 24; b++) {
        for (let i = 0; i < bs; i++) {
          inBuf[i] = 0.1 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
        }
        core.process([inBuf, undefined, undefined, undefined], outL, outR, bs);
        cap.set(outL, b * bs);
      }
      return measureRms(cap, bs * 10);
    };

    expect(probeReturnWithMaster(0.75)).toBeGreaterThan(0.01);
    expect(probeReturnWithMaster(0)).toBeLessThan(1e-5);

    // 2) Channel Mute coherente: silencia tapeOut, envíos FX A/B y eco BBD
    const mm30 = new Mm30MixerUnit(PROJECT_SAMPLE_RATE);
    mm30.setChannelState(
      1,
      { inputSource: 'mic-line', trimDb: 12, fader: 0.75, pan: 0, echoSend: 0.9, mute: true },
      true
    );
    mm30.setEchoState({ enabled: true, time: 0.3, repeat: 0.5, level: 0.9 });
    mm30.setMasterFader(0.75);
    let maxTape1 = 0;
    let maxStereo = 0;
    for (let i = 0; i < 4096; i++) {
      const s = 0.2 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      const out = mm30.processSample({
        micLineIn: [s, 0, 0, 0],
        tapeIn: [0, 0, 0, 0],
        auxInL: 0,
        auxInR: 0,
      });
      maxTape1 = Math.max(maxTape1, Math.abs(out.tapeOut[0]));
      maxStereo = Math.max(maxStereo, Math.abs(out.stereoOutL), Math.abs(out.stereoOutR));
    }
    expect(maxTape1).toBe(0);
    expect(maxStereo).toBeLessThan(1e-3);

    // 3) printChannelInsertsToRecord = false graba señal limpia (sin +10 dB insert) mientras mantiene insert en mezcla
    const runRecordPrintCheck = (printInserts: boolean) => {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'yamaha-mt44');
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      ext.mt44.tracks[0].mode = 'rec';
      const mmState = createDefaultMm30SessionState();
      mmState.channels[0].inputSource = 'mic-line';
      mmState.channels[0].fader = 0.75;
      mmState.masterFader = 0.75;
      ext.mm30 = mmState as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });

      const graph = createDefaultUniversalRoutingConfig(YAMAHA_MT44_CAPABILITIES);
      graph.outputConfig = {
        printChannelInsertsToRecord: printInserts,
        printReturnsToMixdown: true,
        printMasterInsertsToMixdown: true,
      };
      const acc = graph.processorSlots.find((s) => s.id === 'slot-ch1-access');
      if (acc) {
        acc.processorType = 'ehx-lpb1';
        acc.bypassed = false;
        acc.params = { ...getDefaultParamsForProcessor('ehx-lpb1'), boost: 0.9 };
      }
      core.handleMessage({ type: 'universalRouting', config: graph, immediate: true });
      core.handleMessage({ type: 'record' });

      const bs = 256;
      const inBuf = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      for (let b = 0; b < 24; b++) {
        for (let i = 0; i < bs; i++) {
          inBuf[i] = 0.04 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
        }
        core.process([inBuf, undefined, undefined, undefined], outL, outR, bs);
      }
      core.handleMessage({ type: 'stop' });

      // Reproducir lo grabado en cinta con insert desactivado para medir la huella real en cinta
      acc!.processorType = 'bypass';
      core.handleMessage({ type: 'universalRouting', config: graph, immediate: true });
      core.handleMessage({
        type: 'restoreTransport',
        snapshot: {
          state: 'STOP',
          positionMeters: 0,
          linearVelocityMetersPerSec: 0,
          headEngagement: 0,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        },
      });
      ext.mt44.tracks[0].mode = 'play';
      mmState.channels[0].inputSource = 'tape';
      ext.mm30 = mmState as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });
      core.handleMessage({ type: 'play' });

      const pbCap = new Float32Array(bs * 24);
      for (let b = 0; b < 24; b++) {
        core.process([undefined, undefined, undefined, undefined], outL, outR, bs);
        pbCap.set(outL, b * bs);
      }
      return measureRms(pbCap, bs * 8);
    };

    const recordedClean = runRecordPrintCheck(false);
    const recordedPrinted = runRecordPrintCheck(true);
    expect(recordedClean).toBeGreaterThan(0.01);
    expect(recordedPrinted).toBeGreaterThan(recordedClean * 1.4);
  }, 25000);

  it('14. Ejecuta bounceTracks (PB44 bus-l/bus-r + Dolby C + sensor óptico) y renderStereoMixdown en AudioEngine para yamaha-mt44', () => {
    const engine = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });
    engine.insertNewBlankCassette({
      label: 'Bounce Clean TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    const len = Math.floor(PROJECT_SAMPLE_RATE * 0.25);
    const tone1 = new Float32Array(len);
    const tone2 = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      tone1[i] = 0.2 * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE);
      tone2[i] = 0.2 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    }
    engine.importFloat32ToTrack(0, tone1, PROJECT_SAMPLE_RATE, 'Bounce Src 1');
    engine.importFloat32ToTrack(1, tone2, PROJECT_SAMPLE_RATE, 'Bounce Src 2');

    // Abrir canales 1 y 2 en MM30 y rutear PB44 de pista 4 a bus-l, con Dolby C en pista 4
    engine.updateYamahaMt44Extension((prev) => {
      const mm30 = {
        ...createDefaultMm30SessionState(),
        ...((prev.mm30 as unknown as Partial<Mm30SessionState>) ?? {}),
      };
      mm30.channels = mm30.channels.map((ch, idx) =>
        idx < 2 ? { ...ch, inputSource: 'tape', fader: 0.75, pan: 0 } : ch
      ) as Mm30SessionState['channels'];
      mm30.masterFader = 0.75;
      const pb44 = {
        ...createDefaultPb44SessionState(),
        ...((prev.pb44 as unknown as Partial<Pb44SessionState>) ?? {}),
        mixerOutSelectors: ['tape-out', 'tape-out', 'tape-out', 'bus-l'] as Pb44SessionState['mixerOutSelectors'],
      };
      return {
        ...prev,
        mt44: {
          ...prev.mt44,
          hasReflectiveFoil: true,
          tracks: prev.mt44.tracks.map((tr, idx) =>
            idx === 3 ? { ...tr, mode: 'rec' as const, dolbyMode: 'dolby-c' as const } : { ...tr, mode: 'play' as const }
          ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
        mm30: mm30 as unknown as Record<string, unknown>,
        pb44: pb44 as unknown as Record<string, unknown>,
      };
    });

    // Bounce funciona en modo por defecto de Yamaha ('four-channel') usando PB44 bus-l
    const bounceRes = engine.bounceTracks([0, 1], 3);
    expect(bounceRes.ok).toBe(true);
    const snapAfterBounce = engine.getSnapshot();
    const bouncedRegion = snapAfterBounce.session.tracks[3].recordings[0];
    expect(bouncedRegion).toBeDefined();
    expect(bouncedRegion?.generation).toBe(2);
    expect(bouncedRegion?.nrMode).toBe('dolby-c');
    expect(snapAfterBounce.session.history.some((h) => h.type === 'bounce')).toBe(true);

    // Sensor óptico sin lámina rechaza bounce hacia pista 3 o 4
    engine.updateYamahaMt44Extension((prev) => ({
      ...prev,
      mt44: { ...prev.mt44, hasReflectiveFoil: false },
    }));
    const blockedBounce = engine.bounceTracks([0, 1], 2);
    expect(blockedBounce.ok).toBe(false);

    // renderStereoMixdown reproduce la pista rebotada aunque haya quedado armada en REC
    engine.updateYamahaMt44Extension((prev) => {
      const mm30 = {
        ...createDefaultMm30SessionState(),
        ...((prev.mm30 as unknown as Partial<Mm30SessionState>) ?? {}),
      };
      mm30.channels = mm30.channels.map((ch, idx) =>
        idx === 3
          ? { ...ch, inputSource: 'tape', fader: 0.75, pan: 0 }
          : { ...ch, inputSource: 'off', fader: 0 }
      ) as Mm30SessionState['channels'];
      mm30.masterFader = 0.75;
      return {
        ...prev,
        mt44: {
          ...prev.mt44,
          hasReflectiveFoil: true,
          tracks: prev.mt44.tracks.map((tr, idx) =>
            idx === 3 ? { ...tr, mode: 'rec' as const } : tr
          ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
        mm30: mm30 as unknown as Record<string, unknown>,
      };
    });
    const mix = engine.renderStereoMixdown('Yamaha Bounced Mix');
    expect(mix.wavBlob.size).toBeGreaterThan(44);
    expect(measureRms(mix.externalSupport.leftChannel.subarray(2000, 10000), 0)).toBeGreaterThan(0.01);

    engine.dispose();
  }, 25000);
});
