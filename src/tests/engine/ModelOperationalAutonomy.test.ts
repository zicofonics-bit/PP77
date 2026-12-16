import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { YamahaMm30BbdEcho } from '../../dsp/effects/YamahaMm30BbdEcho';
import { Clarion7BandGraphicEq } from '../../dsp/equalizers/EqClarion5500';
import { YamahaMm30GraphicEq } from '../../dsp/equalizers/EqYamahaMm30';
import { BiquadFilter } from '../../dsp/filters/BiquadFilter';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { ClarionXa5500EchoUnit } from '../../machines/clarion5500/ClarionXa5500EchoUnit';
import { ClarionXa5500MixerUnit } from '../../machines/clarion5500/ClarionXa5500MixerUnit';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineCapabilities } from '../../machines/MachineRegistry';
import {
  createDefaultUniversalRoutingConfig,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import { makeChannelAutomationTarget } from '../../session/CaseAutomation';
import { createDefaultClarion5500SystemSessionExtension } from '../../session/MachineSessionExtensions';

const ALL_MACHINES: readonly MachineId[] = [
  'teac-144',
  'tascam-244',
  'tascam-246',
  'fostex-250',
  'yamaha-mt44',
  'clarion-5500',
  'fostex-x15',
  'cutec-mr402',
];

describe('Autonomía operativa de modelos, carga bajo demanda y procesamiento selectivo', () => {
  it('1. Al iniciar C.A.S.E. solo se instancia el modelo activo y el grafo de routing vacío no declara trabajo activo', () => {
    for (const initialMachine of ALL_MACHINES) {
      const engine = new AudioEngine(undefined, { machineId: initialMachine, sampleRate: 48000 });
      const stats = engine.getCaseContainer().getWorkspaceStats();

      expect(stats.activeMachineId).toBe(initialMachine);
      expect(stats.retainedRuntimeMachineCount).toBe(1);
      expect(stats.retainedMachineIds).toEqual([initialMachine]);

      // Incluso con subgroup-1 habilitado por defecto pero sin canales entrantes, el grafo DAG permanece inactivo
      const profile = resolveMachineCapabilities(initialMachine);
      const routingEngine = new UniversalRoutingEngine(
        48000,
        profile,
        createDefaultUniversalRoutingConfig(profile)
      );
      expect(routingEngine.hasActiveUniversalGraphWork()).toBe(false);
      expect((routingEngine as unknown as { needsSampleFrameClear: boolean }).needsSampleFrameClear).toBe(false);

      // Si se conecta una fuente al subgroup-1, el grafo pasa inmediatamente a activo
      const activeCfg = createDefaultUniversalRoutingConfig(profile);
      activeCfg.connections.push({
        id: 'bus-ch1-sub1',
        type: 'bus',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'subgroup-1',
        signalType: 'bus-sum',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 0.75, pan: 0 },
      });
      routingEngine.applyConfig(activeCfg, true);
      expect(routingEngine.hasActiveUniversalGraphWork()).toBe(true);

      engine.dispose();
    }
  });

  it('2. Los módulos opcionales de Clarion XA-5500 y Yamaha MM30 difieren sus buffers/filtros hasta activarse y los liberan al apagarse', () => {
    // 2a. Clarion Echo: buffer 32768 muestras (~128 KB) diferido hasta mode !== 'off'
    const echo = new ClarionXa5500EchoUnit(48000);
    expect(echo.hasAllocatedBuffer()).toBe(false);
    expect(echo.processSample(0.5)).toBe(0);
    expect(echo.hasAllocatedBuffer()).toBe(false);

    echo.applyState({ mode: 'echo-1', delayMs: 145, repeat: 0.45, level: 0.6 }, true);
    expect(echo.hasAllocatedBuffer()).toBe(true);
    let maxEchoOut = 0;
    for (let i = 0; i < 8000; i++) {
      const y = echo.processSample(i === 0 ? 0.8 : 0);
      if (Math.abs(y) > maxEchoOut) maxEchoOut = Math.abs(y);
    }
    expect(maxEchoOut).toBeGreaterThan(0.05);

    // Transición dinámica a 'off': conserva buffer mientras decae y lo libera al completar la cola
    echo.applyState({ mode: 'off', delayMs: 145, repeat: 0.45, level: 0.6 }, false);
    expect(echo.hasAllocatedBuffer()).toBe(true);
    for (let i = 0; i < 4096; i++) {
      echo.processSample(0);
    }
    expect(echo.hasAllocatedBuffer()).toBe(false);

    // 2b. Clarion XS-5500 3-way speaker filters: diferidos hasta speakerMonitorEnabled && xs5500SpeakersEnabled
    const mixer = new ClarionXa5500MixerUnit(48000);
    const clarionExt = createDefaultClarion5500SystemSessionExtension();
    clarionExt.xa5500.speakerMonitorEnabled = false;
    clarionExt.xa5500.xs5500SpeakersEnabled = false;
    mixer.applyState(clarionExt.xa5500, true);
    expect(mixer.hasAllocatedSpeakerFilters()).toBe(false);

    clarionExt.xa5500.speakerMonitorEnabled = true;
    clarionExt.xa5500.xs5500SpeakersEnabled = true;
    mixer.applyState(clarionExt.xa5500, true);
    expect(mixer.hasAllocatedSpeakerFilters()).toBe(true);

    clarionExt.xa5500.xs5500SpeakersEnabled = false;
    mixer.applyState(clarionExt.xa5500, true);
    expect(mixer.hasAllocatedSpeakerFilters()).toBe(false);

    // 2c. Yamaha MM30 BBD Echo: cubetas MN3008 (2048) y 4 biquads diferidos cuando está apagado
    const bbd = new YamahaMm30BbdEcho(48000);
    bbd.setEnabled(false);
    expect(bbd.hasAllocatedResources()).toBe(false);
    expect(bbd.processSample(0.4)).toBe(0);
    expect(bbd.hasAllocatedResources()).toBe(false);

    bbd.setEnabled(true);
    expect(bbd.hasAllocatedResources()).toBe(true);
    bbd.setEnabled(false);
    expect(bbd.hasAllocatedResources()).toBe(false);
  });

  it('3. Al alternar repetidamente entre los 8 modelos no se acumulan kernels, workspaces prístinos, AudioContexts ni listeners', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144', sampleRate: 48000 });
    const ensureLocal = engine as unknown as {
      ensureLocalKernelSynced: (immediate?: boolean) => Tascam244DspKernel;
      kernel: Tascam244DspKernel | null;
      liveTelemetryListeners: Set<unknown>;
      audioDeviceCatalogListeners: Set<unknown>;
      ctx: AudioContext | null;
    };

    const baselineTelListeners = ensureLocal.liveTelemetryListeners.size;
    const baselineCatListeners = ensureLocal.audioDeviceCatalogListeners.size;
    const initialCtx = ensureLocal.ctx;

    const core = new WorkletProcessorCore(
      48000,
      () => {},
      engine.getSnapshot().cassette.totalLengthMeters,
      'teac-144',
      { projectSampleRate: 48000 }
    );

    const seenWorkletKernels: Tascam244DspKernel[] = [];

    // 3 ciclos completos por los 8 modelos (24 cambios)
    for (let cycle = 0; cycle < 3; cycle++) {
      for (const mId of ALL_MACHINES) {
        const res = engine.selectMachine(mId, { seedDemo: false });
        expect(res.ok).toBe(true);

        const localKernel = ensureLocal.ensureLocalKernelSynced(true);
        expect(localKernel.isDisposed()).toBe(false);
        expect(localKernel.getAllocatedDspResources().machineId).toBe(mId);

        core.handleMessage({ type: 'setMachine', machineId: mId });
        const wkKernel = core.getKernel();
        expect(wkKernel.isDisposed()).toBe(false);
        expect(wkKernel.getAllocatedDspResources().machineId).toBe(mId);
        for (const prev of seenWorkletKernels) {
          if (prev !== wkKernel) expect(prev.isDisposed()).toBe(true);
        }
        seenWorkletKernels.push(wkKernel);

        const wsStats = engine.getCaseContainer().getWorkspaceStats();
        expect(wsStats.retainedRuntimeMachineCount).toBe(1);
        expect(wsStats.retainedCount).toBe(1);
        expect(ensureLocal.ctx).toBe(initialCtx);
      }
    }

    expect(ensureLocal.liveTelemetryListeners.size).toBe(baselineTelListeners);
    expect(ensureLocal.audioDeviceCatalogListeners.size).toBe(baselineCatListeners);

    core.handleMessage({ type: 'dispose' });
    engine.dispose();
  });

  it('4. BiquadFilter y los EQ gráficos de 7 bandas preservan rampas/colas dinámicas y hacen bypass O(1) exacto al quedar planos', () => {
    // 4a. BiquadFilter identity short-circuit + tail drain
    const biquad = new BiquadFilter(48000);
    expect(biquad.isIdentityPassThrough()).toBe(true);
    expect(biquad.processSample(0.25)).toBe(0.25);

    biquad.setParameters('peaking', 1000, 1.4, 8, true);
    expect(biquad.isIdentityPassThrough()).toBe(false);
    // Excitamos z1/z2
    for (let i = 0; i < 64; i++) {
      biquad.processSample(Math.sin(i * 0.2) * 0.5);
    }
    expect(Math.abs(biquad.getRawZ1()) + Math.abs(biquad.getRawZ2())).toBeGreaterThan(1e-4);

    // Transición dinámica a identidad (immediate=false): NO debe truncar la cola mientras coefs/estados decaen
    biquad.setCoefficients(1, 0, 0, 0, 0, false);
    expect(biquad.isIdentityPassThrough()).toBe(false);
    let observedNonZeroTailAfterZeroInput = false;
    for (let i = 0; i < 16000; i++) {
      const y = biquad.processSample(0);
      if (i > 2 && Math.abs(y) > 1e-6) {
        observedNonZeroTailAfterZeroInput = true;
      }
    }
    expect(observedNonZeroTailAfterZeroInput).toBe(true);
    expect(biquad.isSettled()).toBe(true);
    expect(biquad.isIdentityPassThrough()).toBe(true);

    const block = new Float32Array([0.1, -0.2, 0.3, -0.4]);
    const copy = new Float32Array(block);
    biquad.processBlockInPlace(copy, 4);
    expect(Array.from(copy)).toEqual(Array.from(block));

    // 4b. Clarion7BandGraphicEq y YamahaMm30GraphicEq: rampa suave hasta 0 dB antes de pasar a reposo
    const clarionEq = new Clarion7BandGraphicEq(48000);
    const yamahaEq = new YamahaMm30GraphicEq(48000);
    expect(clarionEq.processStereoSample(0.3, -0.2)).toEqual([0.3, -0.2]);
    const yOut = { left: 0, right: 0 };
    yamahaEq.processStereoOut(0.3, -0.2, yOut);
    expect(yOut).toEqual({ left: 0.3, right: -0.2 });

    clarionEq.setBandGainDb(3, 9, true);
    yamahaEq.setBandGainDb(3, 9, true);
    for (let i = 0; i < 128; i++) {
      clarionEq.processStereoSample(0.25, 0.25);
      yamahaEq.processStereoOut(0.25, 0.25, yOut);
    }

    // Mover dinámicamente a 0 dB (sin corte brusco)
    clarionEq.setBandGainDb(3, 0, false);
    yamahaEq.setBandGainDb(3, 0, false);
    let clarionMidRamp = 0;
    let yamahaMidRamp = 0;
    for (let i = 0; i < 12000; i++) {
      const c = clarionEq.processStereoSample(i === 0 ? 0.2 : 0, 0);
      yamahaEq.processStereoOut(i === 0 ? 0.2 : 0, 0, yOut);
      if (i === 20) {
        clarionMidRamp = c[0];
        yamahaMidRamp = yOut.left;
      }
    }
    expect(Math.abs(clarionMidRamp)).toBeGreaterThan(1e-4);
    expect(Math.abs(yamahaMidRamp)).toBeGreaterThan(1e-4);
    // Tras drenar, vuelve a bypass O(1) bit-exacto
    expect(clarionEq.processStereoSample(0.1234, -0.5678)).toEqual([0.1234, -0.5678]);
    yamahaEq.processStereoOut(0.1234, -0.5678, yOut);
    expect(yOut).toEqual({ left: 0.1234, right: -0.5678 });
  });

  it('5. Conserva PRE, EQ, inserts, faders, routing, automatización, NR y PCM al abandonar y recuperar un modelo', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246', sampleRate: 48000 });
    engine.selectMachine('tascam-246', { seedDemo: false });

    const pcm = new Float32Array(1024);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = 0.28 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    }
    engine.getTapeMedium().writeBlock(2, 0, pcm, pcm.length);

    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, {
      ...ch0,
      trimDb: 18,
      eqLowMidGainDb: 4.5,
      eqMidHighGainDb: -3.0,
      fader: 0.67,
      pan: 0.35,
    });
    engine.setChannelAccessInsert(0, 'tape-saturator');
    engine.setMasterFader(0.79);
    engine.setAuxReturnGain(0.48);
    engine.seekToMeters(2.5);
    const target = makeChannelAutomationTarget(1, 'fader');
    engine.setAutomationMode('write');
    engine.upsertAutomationPoint(target, 1.0, 0.52);

    // Visitar modelos alternativos (incluyendo dedicados como clarion-5500 y yamaha-mt44) y modificar otro modelo
    engine.selectMachine('clarion-5500', { seedDemo: false });
    engine.updateClarion5500Extension((ext) => ({
      ...ext,
      xa5500: {
        ...ext.xa5500,
        echo: { mode: 'echo-1', delayMs: 180, repeat: 0.5, level: 0.7 },
      },
    }));

    engine.selectMachine('fostex-250', { seedDemo: false });
    engine.selectMachine('tascam-246');

    const restored = engine.getSnapshot();
    expect(restored.session.machineId).toBe('tascam-246');
    expect(restored.session.mixer.channels[0].trimDb).toBe(18);
    expect(restored.session.mixer.channels[0].eqLowMidGainDb).toBe(4.5);
    expect(restored.session.mixer.channels[0].eqMidHighGainDb).toBe(-3.0);
    expect(restored.session.mixer.channels[0].fader).toBeCloseTo(0.67, 5);
    expect(restored.session.mixer.channels[0].pan).toBeCloseTo(0.35, 5);
    expect(restored.accessInserts[0]).toBe('tape-saturator');
    expect(restored.session.mixer.masterFader).toBeCloseTo(0.79, 5);
    expect(restored.auxReturnGain).toBeCloseTo(0.48, 5);
    expect(engine.getLiveTelemetry().transport.positionMeters).toBeCloseTo(2.5, 4);
    expect(
      engine.getAutomationState().lanes.find((l) => l.target === target)?.points
    ).toMatchObject([{ positionMeters: 1.0, value: 0.52 }]);

    const readBack = new Float32Array(1024);
    engine.getTapeMedium().readBlock(2, 0, readBack, readBack.length);
    let maxDiff = 0;
    for (let i = 0; i < pcm.length; i++) {
      const d = Math.abs(readBack[i] - pcm[i]);
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBe(0);

    // Regresar a Clarion también recupera su configuración de Echo guardada
    engine.selectMachine('clarion-5500');
    expect(engine.getClarion5500Extension().xa5500.echo.mode).toBe('echo-1');
    expect(engine.getClarion5500Extension().xa5500.echo.delayMs).toBe(180);

    engine.dispose();
  });

  it('6. Micro-benchmark determinista en Node: rutas en reposo / bypass O(1) vs activas (no sustituye perfilado real en navegador)', () => {
    const samples = 48000 * 2; // 2 segundos @ 48 kHz

    // A. Clarion7BandGraphicEq: plano (fast-path) vs 7 bandas activas
    const flatEq = new Clarion7BandGraphicEq(48000);
    const activeEq = new Clarion7BandGraphicEq(48000);
    activeEq.setAllBands([3, -2, 4, 1, -3, 2, 5], true);

    const t0FlatEq = performance.now();
    let accFlatEq = 0;
    for (let i = 0; i < samples; i++) {
      const out = flatEq.processStereoSample(0.01, -0.01);
      accFlatEq += out[0];
    }
    const flatEqMs = performance.now() - t0FlatEq;

    const t0ActEq = performance.now();
    let accActEq = 0;
    for (let i = 0; i < samples; i++) {
      const out = activeEq.processStereoSample(0.01, -0.01);
      accActEq += out[0];
    }
    const actEqMs = performance.now() - t0ActEq;

    expect(Number.isFinite(accFlatEq + accActEq)).toBe(true);
    expect(flatEqMs).toBeLessThan(actEqMs);

    // B. ClarionXa5500MixerUnit con 4 canales en 'off' asentados vs 4 canales 'line' activos
    const offMixer = new ClarionXa5500MixerUnit(48000);
    const activeMixer = new ClarionXa5500MixerUnit(48000);
    const extOff = createDefaultClarion5500SystemSessionExtension().xa5500;
    const extAct = createDefaultClarion5500SystemSessionExtension().xa5500;
    for (let ch = 0; ch < 4; ch++) {
      extOff.channels[ch].inputSource = 'off';
      extAct.channels[ch].inputSource = 'mic-line';
      extAct.channels[ch].bassDb = 3;
      extAct.channels[ch].trebleDb = -2;
    }
    offMixer.applyState(extOff, true);
    activeMixer.applyState(extAct, true);

    const mixInput = {
      xdTrackOuts: [0, 0, 0, 0] as const,
      extLineIn: [0.02, -0.02, 0.01, -0.01] as const,
      xdSendBusIn: 0,
      xdMixOutL: 0,
      xdMixOutR: 0,
      xdMixOutConnected: false,
      stereoDeckPbL: 0,
      stereoDeckPbR: 0,
      monitorFromStereoDeck: false,
    };

    const t0OffMix = performance.now();
    let accOffMix = 0;
    for (let i = 0; i < 48000; i++) {
      accOffMix += offMixer.processSample(mixInput).masterOutL;
    }
    const offMixMs = performance.now() - t0OffMix;

    const t0ActMix = performance.now();
    let accActMix = 0;
    for (let i = 0; i < 48000; i++) {
      accActMix += activeMixer.processSample(mixInput).masterOutL;
    }
    const actMixMs = performance.now() - t0ActMix;

    expect(Number.isFinite(accOffMix + accActMix)).toBe(true);
    expect(offMixMs).toBeLessThan(actMixMs);

    // C. UniversalRoutingEngine vacío por defecto vs con ruta subgroup-1 activa
    const capProfile = resolveMachineCapabilities('tascam-244');
    const idleRouter = new UniversalRoutingEngine(
      48000,
      capProfile,
      createDefaultUniversalRoutingConfig(capProfile)
    );
    expect(idleRouter.hasActiveUniversalGraphWork()).toBe(false);
    expect((idleRouter as unknown as { needsSampleFrameClear: boolean }).needsSampleFrameClear).toBe(false);

    const activeCfg = createDefaultUniversalRoutingConfig(capProfile);
    activeCfg.connections.push({
      id: 'bus-ch1-sub1-bench',
      type: 'bus',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'subgroup-1',
      signalType: 'bus-sum',
      channelFormat: 'stereo',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.75, pan: 0 },
    });
    const activeRouter = new UniversalRoutingEngine(
      48000,
      capProfile,
      activeCfg
    );
    expect(activeRouter.hasActiveUniversalGraphWork()).toBe(true);

    const t0IdleRout = performance.now();
    let accIdleRout = 0;
    for (let i = 0; i < 48000; i++) {
      idleRouter.beginSampleFrame();
      const b = idleRouter.processUniversalBusesAndReturnsSample();
      accIdleRout += b.subgroupMasterL;
    }
    const idleRoutMs = performance.now() - t0IdleRout;

    const t0ActRout = performance.now();
    let accActRout = 0;
    for (let i = 0; i < 48000; i++) {
      activeRouter.beginSampleFrame();
      activeRouter.emitSourceSignalSample('ch-1', 0.02, 0.02, 'mono');
      const b = activeRouter.processUniversalBusesAndReturnsSample();
      accActRout += b.subgroupMasterL;
    }
    const actRoutMs = performance.now() - t0ActRout;

    expect(Number.isFinite(accIdleRout + accActRout)).toBe(true);
    expect(idleRoutMs).toBeLessThan(actRoutMs);

    console.info(
      `[NODE-BENCH] GraphicEQ flat=${flatEqMs.toFixed(2)}ms vs 7-band=${actEqMs.toFixed(2)}ms | ` +
        `Clarion4Ch off=${offMixMs.toFixed(2)}ms vs line=${actMixMs.toFixed(2)}ms | ` +
        `Routing idle=${idleRoutMs.toFixed(2)}ms vs activeSubgroup=${actRoutMs.toFixed(2)}ms`
    );
  });
});
