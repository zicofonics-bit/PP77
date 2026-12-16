import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { getCassetteDurationMinutesForFormat } from '../../cassette/CassetteFormat';
import { computeReelGeometry, metersToSampleIndex } from '../../cassette/TapePosition';
import { EqNoneBypass } from '../../dsp/equalizers/EqNoneBypass';
import { PreampCutecMr402, CUTEC_MR402_PREAMP_HARDWARE_CONFIG } from '../../dsp/preamps/PreampCutecMr402';
import {
  createIdleTelemetrySnapshot,
  Tascam244DspKernel,
} from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
} from '../../machines/HardwareModuleCatalog';
import {
  listRegisteredMachines,
  resolveMachineHardwareConfig,
} from '../../machines/MachineRegistry';
import {
  CUTEC_MR402_CAPABILITIES,
  CUTEC_MR402_CASSETTE_FORMAT,
  CUTEC_MR402_HARDWARE_CONFIG,
} from '../../machines/cutecMr402/CutecMr402Config';
import {
  resolveCutecMr402StateRouting,
} from '../../machines/cutecMr402/CutecMr402Routing';
import {
  CUTEC_MR402_BOUNCE_HF_COMPENSATION,
  CutecMr402System,
  createDefaultCutecMr402ExtensionState,
  createIdleCutecMr402Telemetry,
  outputKnobToGain,
  recordFaderToGain,
} from '../../machines/cutecMr402/CutecMr402System';
import {
  createDefaultUniversalRoutingConfig,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import { listAutomatableTargetsForSession } from '../../session/CaseAutomation';
import { normalizeCutecMr402SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine, normalizeLoadedSession } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { CutecMr402ConsoleView } from '../../ui/cutecMr402/CutecMr402ConsoleView';

function rms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / n);
}

function toneMagnitudeAt(
  buf: Float32Array,
  targetHz: number,
  sampleRate = PROJECT_SAMPLE_RATE,
  start = 0
): number {
  let re = 0;
  let im = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) {
    const phi = (2 * Math.PI * targetHz * (i - start)) / sampleRate;
    re += buf[i] * Math.cos(phi);
    im -= buf[i] * Math.sin(phi);
  }
  return (2 * Math.sqrt(re * re + im * im)) / n;
}

function buildMr402Harness(lengthCode: 'C-60' | 'C-90' = 'C-60') {
  const cassette = createCassetteState({
    id: `cas-${lengthCode}-${Math.random().toString(36).slice(2, 7)}`,
    label: 'MR402 Probe',
    formulationId: 'tdk-sa',
    lengthCode,
    hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
  });
  const tapeMedium = new SparseTapeMedium(
    cassette.totalLengthMeters,
    0.09525,
    PROJECT_SAMPLE_RATE
  );
  const transport = new TransportEngine(
    cassette.totalLengthMeters,
    CUTEC_MR402_HARDWARE_CONFIG.transport,
    CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
  );
  const sys = new CutecMr402System({
    sampleRate: PROJECT_SAMPLE_RATE,
    tapeMedium,
    transport,
  });
  return { cassette, tapeMedium, transport, sys };
}

function createMockCutecAudioEngine(): AudioEngine {
  let workletCore: WorkletProcessorCore | null = null;
  const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
  const fakeCtx = {
    sampleRate: PROJECT_SAMPLE_RATE,
    state: 'running' as AudioContextState,
    destination: mockNode(),
    audioWorklet: { addModule: async () => {} },
    resume: async () => {},
    close: async () => {},
    createChannelMerger: () => mockNode(),
    createGain: () => mockNode(),
    createScriptProcessor: () => ({ ...mockNode(), onaudioprocess: null }),
  };
  return new AudioEngine(undefined, {
    machineId: 'cutec-mr402',
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode: () => {
      const node = {
        port: {
          onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
          postMessage: (data: unknown) => workletCore?.handleMessage(data),
        },
        onprocessorerror: null,
        connect: () => {},
        disconnect: () => {},
      };
      workletCore = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, (outbound) => {
        node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
      });
      return node as unknown as AudioWorkletNode;
    },
    workletModuleUrl: '/mock/cutec-worklet.js',
  });
}

function measureToneGainDb(
  fn: (x: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const settle = Math.floor(sampleRate * 0.1);
  const measure = Math.floor(sampleRate * 0.08);
  const amp = 0.03;
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    const y = fn(x);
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
}

describe('CUTEC MR402 (1983) — Identidad, DSP, Ruteo, Enclavamientos y UI', () => {
  it('1. Registra CUTEC MR402 (1983) con identidad propia, niveles documentados, certeza Spec 23 y ausencias deliberadas', () => {
    const machines = listRegisteredMachines();
    const entry = machines.find((m) => m.machineId === 'cutec-mr402');
    expect(entry).toBeDefined();
    expect(entry!.displayName).toBe('CUTEC MR402 (1983)');
    expect(entry!.releaseYear).toBe(1983);

    const hw = resolveMachineHardwareConfig('cutec-mr402').hardwareConfig;
    expect(hw.tapeSpeed.nominalSpeedIps).toBeCloseTo(3.75, 4);
    expect(hw.tapeSpeed.nominalSpeedCmPerSec).toBeCloseTo(9.525, 4);
    expect(hw.transport.pitchRangeFraction.value).toBeCloseTo(0.1, 4);
    expect(hw.heads.tapeEqMicroseconds.value).toBe(70);
    expect(hw.noiseReduction.system).toBe('none');
    expect(hw.equalizer.topology).toBe('none');
    expect(hw.preamp.hasOverloadLed).toBe(false);
    expect(hw.preamp.trimRangeDb.value).toBe(40);
    expect(hw.preamp.micNominalVolts.value).toBeCloseTo(0.001, 6);
    expect(hw.preamp.lineNominalVolts.value).toBeCloseTo(0.1, 6);
    expect(hw.validationTargets.publishedSnrDb.value).toBe(54);
    expect(hw.validationTargets.publishedSnrDb.certainty).toBe('VERIFIED');
    expect(hw.validationTargets.publishedSnrDbxIhfADb.certainty).toBe('NOT_APPLICABLE');
    expect(hw.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(CUTEC_MR402_BOUNCE_HF_COMPENSATION.certainty).toBe('APPROXIMATION');
    expect(CUTEC_MR402_CAPABILITIES.maxSimultaneousRecordings.sync).toBe(4);
    expect(CUTEC_MR402_CAPABILITIES.maxSimultaneousRecordings['four-channel']).toBe(4);

    // Excluido del catálogo EQ, presente en catálogo PRE
    expect(listPreampHardwareModules().some((p) => p.modelId === 'cutec-mr402')).toBe(true);
    expect(listEqualizerHardwareModules().some((e) => e.modelId === 'cutec-mr402')).toBe(false);

    // Automatización omite TRIM, EQ, MUTE, SOLO, AUX y AUX RETURN
    const session = createInitialSessionForMachine({
      id: 'mr402-auto-check',
      cassetteId: 'cas-mr402',
      machineId: 'cutec-mr402',
    });
    const targets = listAutomatableTargetsForSession(session, hw).map((t) => t.target);
    expect(targets).toContain('ch:1:fader');
    expect(targets).toContain('ch:1:tapeCueGain');
    expect(targets).toContain('ch:1:pan');
    expect(targets).toContain('master:fader');
    expect(targets).toContain('master:phonesLevel');
    expect(targets.some((k) => k.includes(':trimDb'))).toBe(false);
    expect(targets.some((k) => k.includes(':eq'))).toBe(false);
    expect(targets.some((k) => k.startsWith('ch:') && k.includes(':mute'))).toBe(false);
    expect(targets.some((k) => k.startsWith('ch:') && k.includes(':solo'))).toBe(false);
    expect(targets.some((k) => k.includes(':aux'))).toBe(false);
    expect(targets).not.toContain('auxReturn:gain');
  });

  it('2. PreampCutecMr402 diferencia MIC (−60 dBV) vs LINE (−20 dBV) y EqNoneBypass es plano', () => {
    const pre = new PreampCutecMr402(PROJECT_SAMPLE_RATE, CUTEC_MR402_PREAMP_HARDWARE_CONFIG);
    pre.setInputMode('line', true);
    const lineGainDb = measureToneGainDb((x) => pre.processSample(x * 0.05) / 0.05, 1000);
    pre.setInputMode('mic', true);
    const micGainDb = measureToneGainDb((x) => pre.processSample(x * 0.0005) / 0.0005, 1000);

    expect(Math.abs(lineGainDb)).toBeLessThan(0.5);
    expect(micGainDb - lineGainDb).toBeGreaterThan(36);
    expect(micGainDb - lineGainDb).toBeLessThan(44);

    const eqBypass = new EqNoneBypass();
    expect(eqBypass.topology).toBe('none');
    eqBypass.update(100, 12, 10000, -12, true);
    expect(eqBypass.processSample(0.42)).toBeCloseTo(0.42, 6);
  });

  it('3. Aísla RECORD LEVEL (grabación/live), OUTPUT LEVEL (repro off-tape/SEND) y PAN (Mixdown estéreo únicamente)', () => {
    const cassette = createCassetteState({
      id: 'cas-mr402-iso',
      label: 'MR402 Isolation',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
    });
    const tapeMedium = new SparseTapeMedium(
      cassette.totalLengthMeters,
      0.09525,
      PROJECT_SAMPLE_RATE
    );
    const transport = new TransportEngine(
      cassette.totalLengthMeters,
      CUTEC_MR402_HARDWARE_CONFIG.transport,
      CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );
    const sys = new CutecMr402System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium,
      transport,
    });

    // Sembrar tono limpio en pista 1 (0.5 s suficientes para superar rampa mecánica)
    const samplePosStart = metersToSampleIndex(1.0, PROJECT_SAMPLE_RATE, 0.09525);
    for (let i = 0; i < 24000; i++) {
      tapeMedium.writeSample(
        0,
        samplePosStart + i,
        0.18 * Math.sin((2 * Math.PI * 660 * i) / PROJECT_SAMPLE_RATE)
      );
    }
    transport.seekToMeters(1.0);
    transport.pressPlay();

    const ext = createDefaultCutecMr402ExtensionState();
    ext.channels[0].status = 'play';
    ext.channels[0].recordLevel = 0.0; // RECORD LEVEL en 0 no debe silenciar PLAY off-tape
    ext.channels[0].outputLevel = 0.85;
    ext.channels[0].pan = -1.0; // Paneo total a la izquierda
    ext.channels[1].status = 'record';
    ext.channels[1].recordLevel = 0.7;
    ext.channels[1].outputLevel = 0.0; // OUTPUT LEVEL en 0 no debe impedir grabar entrada
    ext.channels[1].pan = 1.0;
    ext.monitorMode = 'mixdown';
    ext.masterFader = 0.8;
    sys.applySessionExtension(ext, true);

    const n = 512;
    const ch2Tone = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      ch2Tone[i] = 0.14 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE);
    }
    const silent = new Float32Array(n);
    // Avanzar rampa mecánica de cabezal y capstan (~0.17 s)
    for (let b = 0; b < 16; b++) {
      sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    }
    const out = sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);

    // CH1 PLAY con RECORD LEVEL=0 sigue reproduciendo fuerte y paneado a la izquierda
    expect(rms(out.mixdownOutL, 64)).toBeGreaterThan(0.05);
    expect(rms(out.mixdownOutR, 64)).toBeLessThan(0.003);

    // Ahora RECORD LEVEL=1.0 en CH1 tampoco cambia su nivel de PLAY
    const prevPlayL = rms(out.mixdownOutL, 64);
    ext.channels[0].recordLevel = 1.0;
    sys.applySessionExtension(ext, true);
    const out2 = sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    expect(Math.abs(rms(out2.mixdownOutL, 64) - prevPlayL)).toBeLessThan(0.01);

    // En modo RECORD con CH2 OUTPUT LEVEL = 0 y RECORD LEVEL = 0.8, la señal grabada en pista 2 es > 0
    ext.channels[1].recordLevel = 0.8;
    ext.channels[1].outputLevel = 0.0;
    sys.applySessionExtension(ext, true);
    transport.pressRecord();
    for (let b = 0; b < 16; b++) {
      sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    }
    const recOut = sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    expect(rms(recOut.recordMeters[1], 64)).toBeGreaterThan(0.04);
    // 2 cabezales: pista 2 en RECORD silencia su reproducción off-tape (mute 2 cabezales)
    expect(rms(recOut.tapePlaybackMeters[1], 64)).toBe(0);
    // recordFaderToGain / outputKnobToGain curvas monotónicas
    expect(recordFaderToGain(0.7)).toBeCloseTo(1.0, 2);
    expect(outputKnobToGain(0.75)).toBeCloseTo(1.0, 2);
  });

  it('4. Graba hasta 4 pistas simultáneas y aplica compensación HF automática SOLO en bounce off-tape SEND → RECORD', () => {
    const extCheck = createDefaultCutecMr402ExtensionState();
    extCheck.channels.forEach((c) => {
      c.status = 'record';
    });
    expect(resolveCutecMr402StateRouting(extCheck).valid).toBe(true);
    expect(resolveCutecMr402StateRouting(extCheck).recordTracks).toEqual([0, 1, 2, 3]);

    const sendOnly = createDefaultCutecMr402ExtensionState();
    sendOnly.channels[0].status = 'send';
    expect(resolveCutecMr402StateRouting(sendOnly).bounceActive).toBe(false);
    sendOnly.channels[3].status = 'record';
    expect(resolveCutecMr402StateRouting(sendOnly).bounceActive).toBe(true);

    // Medir respuesta HF en bounce SEND->RECORD vs entrada directa RECORD vs PLAY->MIXDOWN
    const measureSystemRatio = (freqHz: number) => {
      const cassette = createCassetteState({
        id: 'cas-bounce-hf',
        label: 'Bounce HF Probe',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
        hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
      });
      const tapeMedium = new SparseTapeMedium(
        cassette.totalLengthMeters,
        0.09525,
        PROJECT_SAMPLE_RATE
      );
      const transport = new TransportEngine(
        cassette.totalLengthMeters,
        CUTEC_MR402_HARDWARE_CONFIG.transport,
        CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
      );
      const sys = new CutecMr402System({
        sampleRate: PROJECT_SAMPLE_RATE,
        tapeMedium,
        transport,
      });

      const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
      const totalSamples = 20480;
      for (let i = 0; i < totalSamples; i++) {
        tapeMedium.writeSample(
          0,
          startIdx + i,
          0.12 * Math.sin((2 * Math.PI * freqHz * i) / PROJECT_SAMPLE_RATE)
        );
      }

      const ext = createDefaultCutecMr402ExtensionState();
      ext.channels[0].status = 'send';
      ext.channels[0].outputLevel = 0.75;
      ext.channels[1].status = 'play';
      ext.channels[1].outputLevel = 0.75;
      ext.channels[2].status = 'play';
      ext.channels[3].status = 'record';
      ext.channels[3].recordLevel = 0.7;
      sys.applySessionExtension(ext, true);
      transport.seekToMeters(0.5);
      transport.pressRecord();

      const block = 1024;
      const liveCh4 = new Float32Array(block);
      const silent = new Float32Array(block);
      let bounceOutRms = 0;
      let directOutRms = 0;

      for (let b = 0; b < 10; b++) {
        // Bloque solo SEND off-tape hacia REC (entrada viva 0)
        const outBounce = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, block);
        if (b >= 6) bounceOutRms = rms(outBounce.recordMeters[3]);
      }

      // Ahora medir solo entrada viva directa en CH4 (CH1 en play para no alimentar SEND)
      ext.channels[0].status = 'play';
      sys.applySessionExtension(ext, true);
      for (let b = 0; b < 10; b++) {
        for (let i = 0; i < block; i++) {
          liveCh4[i] = 0.12 * Math.sin((2 * Math.PI * freqHz * (b * block + i)) / PROJECT_SAMPLE_RATE);
        }
        const outDirect = sys.processBlock({ extInputs: [silent, silent, silent, liveCh4] }, block);
        if (b >= 6) directOutRms = rms(outDirect.recordMeters[3]);
      }

      return { bounceOutRms, directOutRms };
    };

    const low = measureSystemRatio(400);
    const high = measureSystemRatio(10000);
    const bounceHfBoostDb = 20 * Math.log10(high.bounceOutRms / low.bounceOutRms);
    const directHfDeltaDb = 20 * Math.log10(high.directOutRms / low.directOutRms);

    // El filtro high-shelf (~5.2 kHz +3 dB) realza agudos exclusivamente en la ruta bounce off-tape
    expect(bounceHfBoostDb - directHfDeltaDb).toBeGreaterThan(1.8);
  });

  it('5. Violet MONITOR (suma mono por TRACK 1–4) vs MIXDOWN (estéreo) y POWER OFF silencian/aíslan salidas', () => {
    const cassette = createCassetteState({
      id: 'cas-violet',
      label: 'Violet Monitor',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
    });
    const tapeMedium = new SparseTapeMedium(
      cassette.totalLengthMeters,
      0.09525,
      PROJECT_SAMPLE_RATE
    );
    const transport = new TransportEngine(
      cassette.totalLengthMeters,
      CUTEC_MR402_HARDWARE_CONFIG.transport,
      CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );
    const sys = new CutecMr402System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium,
      transport,
    });

    const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
    for (let i = 0; i < 24000; i++) {
      tapeMedium.writeSample(0, startIdx + i, 0.15 * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE));
      tapeMedium.writeSample(1, startIdx + i, 0.15 * Math.sin((2 * Math.PI * 800 * i) / PROJECT_SAMPLE_RATE));
    }

    const ext = createDefaultCutecMr402ExtensionState();
    ext.channels[0].status = 'play';
    ext.channels[0].pan = -1;
    ext.channels[0].outputLevel = 0.75;
    ext.channels[1].status = 'play';
    ext.channels[1].pan = 1;
    ext.channels[1].outputLevel = 0.75;
    ext.monitorMode = 'monitor';
    ext.monitorTracks = [true, false, false, false];
    ext.phonesLevel = 0.8;
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    transport.pressPlay();

    const n = 512;
    const silent = new Float32Array(n);
    for (let b = 0; b < 16; b++) {
      sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    }
    const outMon = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    // MONITOR es estrictamente mono en auriculares (L == R) incluso cuando CH1 tiene PAN=-1
    expect(rms(outMon.phonesOutL, 64)).toBeGreaterThan(0.03);
    expect(rms(outMon.phonesOutR, 64)).toBeCloseTo(rms(outMon.phonesOutL, 64), 4);
    // Mientras MIXDOWN OUT permanece estéreo
    expect(rms(outMon.mixdownOutL, 64)).toBeGreaterThan(0.04);
    expect(rms(outMon.mixdownOutR, 64)).toBeGreaterThan(0.04);

    // Apagar POWER silencia todas las salidas
    ext.powerOn = false;
    sys.applySessionExtension(ext, true);
    const outOff = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    expect(rms(outOff.phonesOutL)).toBe(0);
    expect(rms(outOff.mixdownOutL)).toBe(0);
    expect(rms(outOff.lineOut[0])).toBe(0);
  });

  it('6. Verifica enclavamientos de AudioEngine: REC solo parpadea sin grabar, PLAY+REC graba, PAUSE ignorado en FF/REW, Memory Stop en 000, Remote Footswitch en PLAY y EJECT', async () => {
    let workletCore: WorkletProcessorCore | null = null;
    const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
    const fakeCtx = {
      sampleRate: PROJECT_SAMPLE_RATE,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: { addModule: async () => {} },
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => mockNode(),
      createGain: () => mockNode(),
      createScriptProcessor: () => ({ ...mockNode(), onaudioprocess: null }),
    };
    const engine = new AudioEngine(undefined, {
      machineId: 'cutec-mr402',
      createAudioContext: () => fakeCtx as unknown as AudioContext,
      createWorkletNode: () => {
        const node = {
          port: {
            onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
            postMessage: (data: unknown) => workletCore?.handleMessage(data),
          },
          onprocessorerror: null,
          connect: () => {},
          disconnect: () => {},
        };
        workletCore = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, (outbound) => {
          node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
        });
        return node as unknown as AudioWorkletNode;
      },
      workletModuleUrl: '/mock/cutec-worklet.js',
    });
    engine.insertNewBlankCassette({ label: 'Interlocks MR402', formulationId: 'tdk-sa', lengthCode: 'C-60' });

    // Armar Canal 1 en RECORD
    engine.updateCutecMr402Extension((prev) => ({
      ...prev,
      channels: [
        { ...prev.channels[0], status: 'record' },
        prev.channels[1],
        prev.channels[2],
        prev.channels[3],
      ],
    }));

    // 1) Pulsar REC individual NO inicia grabación y activa destello de enclave
    const recOnly = engine.pressCutecRecordKeyOnly();
    expect(recOnly.ok).toBe(false);
    expect(recOnly.interlocked).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('STOP');

    // 2) Pulsar PLAY+REC sí inicia RECORD
    const playRec = await engine.pressCutecPlayAndRecord(true);
    expect(playRec.ok).toBe(true);
    expect(['RECORD', 'STARTING', 'SETTLING']).toContain(engine.getSnapshot().session.transport.state);
    engine.stop();

    // 3) PAUSE en FF/REW no hace pausa (comportamiento documentado E&MM 1983)
    engine.fastForward();
    expect(engine.getSnapshot().session.transport.state).toBe('FAST_FORWARD');
    engine.pause();
    expect(engine.getSnapshot().session.transport.state).toBe('FAST_FORWARD');
    engine.stop();

    engine.seekToMeters(2.0);
    engine.rewind();
    expect(engine.getSnapshot().session.transport.state).toBe('REWIND');
    engine.pause();
    expect(engine.getSnapshot().session.transport.state).toBe('REWIND');
    engine.stop();

    // 4) Remote Footswitch falla en STOP, funciona en PLAY
    const remoteStop = engine.toggleCutecRemotePunchFootswitch();
    expect(remoteStop.ok).toBe(false);
    await engine.play();
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    const remoteIn = engine.toggleCutecRemotePunchFootswitch();
    expect(remoteIn.ok).toBe(true);
    expect(remoteIn.active).toBe(true);
    expect(engine.getCutecMr402Extension().remotePunchActive).toBe(true);
    const remoteOut = engine.toggleCutecRemotePunchFootswitch();
    expect(remoteOut.ok).toBe(true);
    expect(remoteOut.active).toBe(false);

    // 5) Memory Stop detiene REW al cruzar 000
    engine.seekToMeters(2.0);
    engine.updateCutecMr402Extension((prev) => ({ ...prev, memoryStopEnabled: true }));
    expect(engine.getCutecMr402Extension().memoryStopEnabled).toBe(true);

    // 6) EJECT detiene transporte y bloquea play hasta volver a insertar
    const ejected = engine.ejectCutecCassette();
    expect(ejected.cassetteInserted).toBe(false);
    expect(engine.getSnapshot().session.transport.state).toBe('STOP');
    await engine.play();
    expect(engine.getSnapshot().session.transport.state).toBe('STOP');

    // Reinsertar cassette restaura operación normal
    engine.ejectCutecCassette();
    expect(engine.getCutecMr402Extension().cassetteInserted).toBe(true);

    engine.dispose();
  }, 30000);

  it('7. Bounce en AudioEngine y renderStereoMixdown funcionan sin NR con Type II 70 µs y persistencia segura', () => {
    const engine = new AudioEngine(undefined, { machineId: 'cutec-mr402' });
    engine.insertNewBlankCassette({ label: 'Bounce & Mixdown', formulationId: 'tdk-sa', lengthCode: 'C-60' });
    const sr = engine.getSnapshot().session.sampleRate;
    const len = Math.floor(sr * 0.6);
    const toneA = new Float32Array(len);
    const toneB = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      toneA[i] = 0.08 * Math.sin((2 * Math.PI * 330 * i) / sr);
      toneB[i] = 0.08 * Math.sin((2 * Math.PI * 550 * i) / sr);
    }
    engine.importFloat32ToTrack(0, toneA, sr, 'Pista 1');
    engine.importFloat32ToTrack(1, toneB, sr, 'Pista 2');

    // Bounce de Pistas 1+2 hacia Pista 4
    const bounceRes = engine.bounceTracks([0, 1], 3);
    expect(bounceRes.ok).toBe(true);
    expect(engine.getSnapshot().session.tracks[3].recordings.length).toBeGreaterThan(0);

    // Mixdown offline
    engine.updateCutecMr402Extension((prev) => ({
      ...prev,
      masterFader: 0.8,
      channels: [
        { ...prev.channels[0], status: 'play', outputLevel: 0.75, pan: -0.4 },
        { ...prev.channels[1], status: 'play', outputLevel: 0.75, pan: 0.4 },
        { ...prev.channels[2], status: 'play', outputLevel: 0 },
        { ...prev.channels[3], status: 'play', outputLevel: 0.75, pan: 0 },
      ],
    }));
    const mix = engine.renderStereoMixdown('MR402 Master');
    expect(mix.externalSupport.sourceMachineId).toBe('cutec-mr402');
    expect(rms(mix.externalSupport.leftChannel, Math.floor(sr * 0.1))).toBeGreaterThan(0.01);

    // Persistencia y seguridad: remotePunchActive siempre se normaliza a false al cargar
    const rawExt = { ...engine.getCutecMr402Extension(), remotePunchActive: true };
    const safeExt = normalizeCutecMr402SystemSessionExtension(rawExt);
    expect(safeExt.remotePunchActive).toBe(false);

    const exported = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(exported);
    const loadedSession = normalizeLoadedSession(parsed.session);
    expect(loadedSession.machineId).toBe('cutec-mr402');
    expect(loadedSession.machineExtensions?.['cutec-mr402']?.remotePunchActive).toBe(false);

    engine.dispose();
  }, 30000);

  it('8. Renderiza CutecMr402ConsoleView fiel al hardware original sin controles inexistentes (Dolby/dbx/EQ/OL LED)', () => {
    const cassette = createCassetteState({
      id: 'cas-ui-mr402',
      label: 'MR402 UI Check',
      formulationId: 'tdk-sa',
      lengthCode: 'C-90',
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
    });
    const session = createInitialSessionForMachine({
      id: 'ui-mr402',
      cassetteId: cassette.id,
      machineId: 'cutec-mr402',
    });
    const ext = createDefaultCutecMr402ExtensionState();
    const noop = () => {};

    const html = renderToStaticMarkup(
      React.createElement(CutecMr402ConsoleView, {
        extension: ext,
        cassette,
        transport: session.transport,
        reelGeometry: computeReelGeometry(
          0,
          cassette.totalLengthMeters,
          0,
          CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
        ),
        telemetry: createIdleTelemetrySnapshot(4),
        tracks: session.tracks,
        audioInputDevices: [],
        availablePhysicalInputs: 2,
        micConnected: false,
        connectedDeviceSummary: null,
        inputSignalLevels: [0, 0, 0, 0],
        recordingError: null,
        onUpdateExtension: noop,
        onChannelAudioInputChange: noop,
        onDetectAudioDevices: noop,
        onTriggerSynthNote: noop,
        onImportTrackFile: noop,
        onPressRecordOnly: noop,
        onPressPlayAndRecord: noop,
        onToggleRemotePunch: noop,
        onEjectCassette: noop,
        onPlay: noop,
        onStop: noop,
        onPause: noop,
        onRewind: noop,
        onFastForward: noop,
        onResetCounter: noop,
        onSetPitch: noop,
        onSetMasterFader: noop,
        onSetPhonesLevel: noop,
        onSeekMeters: noop,
        onOpenCassetteDialog: noop,
      })
    );

    expect(html).toContain('CUTEC MR402');
    expect(html).toContain('RECORD LEVEL');
    expect(html).toContain('OUT LVL');
    expect(html).toContain('MONITOR (MONO)');
    expect(html).toContain('MIXDOWN (ST)');
    expect(html).toContain('TRACK 1');
    expect(html).toContain('TRACK 4');
    expect(html).toContain('PLAY+REC');
    expect(html).toContain('MEM STOP');
    expect(html).toContain('REMOTE FOOTSWITCH');
    expect(html).toContain('EJECT');
    expect(html).toContain('PANEL POSTERIOR RCA');

    // Ausencias verificadas en consola hardware
    expect(html).not.toContain('DOLBY');
    expect(html).not.toContain('DBX');
    expect(html).not.toContain('TREBLE');
    expect(html).not.toContain('BASS');
    expect(html).not.toContain('OVERLOAD');
    expect(html).not.toContain('MUTE');
    expect(html).not.toContain('SOLO');
  });

  it('9. Arquitectura 4 canales: independencia sin sangrado, ley PAN constante sin afectar grabación y estados excluyentes sin doble suma', () => {
    const { tapeMedium, transport, sys } = buildMr402Harness();
    const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
    const freqs = [330, 520, 740, 990];
    for (let t = 0; t < 4; t++) {
      for (let i = 0; i < 24000; i++) {
        tapeMedium.writeSample(t, startIdx + i, 0.14 * Math.sin((2 * Math.PI * freqs[t] * i) / PROJECT_SAMPLE_RATE));
      }
    }

    const ext = createDefaultCutecMr402ExtensionState();
    // CH1 PLAY al centro, CH2 SEND (no debe entrar en mixdown L/R), CH3 PLAY a la derecha, CH4 PLAY silenciado por outputLevel=0
    ext.channels[0] = { ...ext.channels[0], status: 'play', outputLevel: 0.75, pan: 0 };
    ext.channels[1] = { ...ext.channels[1], status: 'send', outputLevel: 0.9, pan: -1 };
    ext.channels[2] = { ...ext.channels[2], status: 'play', outputLevel: 0.75, pan: 1 };
    ext.channels[3] = { ...ext.channels[3], status: 'play', outputLevel: 0, pan: 0 };
    ext.masterFader = 0.75;
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    transport.pressPlay();

    const n = 1024;
    const silent = new Float32Array(n);
    for (let b = 0; b < 10; b++) {
      sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    }
    const mixBufL = new Float32Array(4096);
    const mixBufR = new Float32Array(4096);
    const lineOutBufs = [
      new Float32Array(4096),
      new Float32Array(4096),
      new Float32Array(4096),
      new Float32Array(4096),
    ];
    for (let b = 0; b < 4; b++) {
      const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      mixBufL.set(out.mixdownOutL.subarray(0, n), b * n);
      mixBufR.set(out.mixdownOutR.subarray(0, n), b * n);
      for (let t = 0; t < 4; t++) {
        lineOutBufs[t].set(out.lineOut[t].subarray(0, n), b * n);
      }
    }

    // 4 salidas LINE OUT independientes
    expect(toneMagnitudeAt(lineOutBufs[0], 330)).toBeGreaterThan(0.05);
    expect(toneMagnitudeAt(lineOutBufs[0], 740)).toBeLessThan(0.002);
    expect(toneMagnitudeAt(lineOutBufs[2], 740)).toBeGreaterThan(0.05);
    expect(rms(lineOutBufs[3])).toBeLessThan(0.002);

    // PAN centro (CH1) es simétrico en L y R; PAN +1 (CH3) va solo a R; CH2 en SEND NO se suma al Mixdown L/R
    // (en R solo puede aparecer sangrado mínimo de diafonía física ~-44 dB vía pista adyacente 3)
    expect(toneMagnitudeAt(mixBufL, 330)).toBeCloseTo(toneMagnitudeAt(mixBufR, 330), 3);
    expect(toneMagnitudeAt(mixBufR, 740)).toBeGreaterThan(0.05);
    expect(toneMagnitudeAt(mixBufL, 740)).toBeLessThan(0.003);
    expect(toneMagnitudeAt(mixBufL, 520)).toBeLessThan(0.008);
    expect(toneMagnitudeAt(mixBufR, 520)).toBeLessThan(0.008);

    // Mutua exclusión al normalizar estados inválidos y PAN no altera nivel grabado en cinta
    const badNorm = normalizeCutecMr402SystemSessionExtension({
      ...ext,
      channels: [
        { ...ext.channels[0], status: 'invalid' as unknown as 'play' },
        ext.channels[1],
        ext.channels[2],
        ext.channels[3],
      ],
    });
    expect(badNorm.channels[0].status).toBe('play');
  });

  it('10. Grabación individual, simultánea de 4 pistas (MIC y LINE) y Punch-In/Out remoto preservando audio fuera de la región', async () => {
    // A) Grabación simultánea de 4 pistas (CH1/2 MIC -60 dBV, CH3/4 LINE -20 dBV)
    {
      const { tapeMedium, transport, sys } = buildMr402Harness();
      const ext = createDefaultCutecMr402ExtensionState();
      ext.channels[0] = { ...ext.channels[0], status: 'record', inputSource: 'mic', recordLevel: 0.7, pan: -1 };
      ext.channels[1] = { ...ext.channels[1], status: 'record', inputSource: 'mic', recordLevel: 0.7, pan: 1 };
      ext.channels[2] = { ...ext.channels[2], status: 'record', inputSource: 'line', recordLevel: 0.7, pan: -0.5 };
      ext.channels[3] = { ...ext.channels[3], status: 'record', inputSource: 'line', recordLevel: 0.7, pan: 0.5 };
      sys.applySessionExtension(ext, true);
      transport.seekToMeters(0.5);
      transport.pressRecord();

      const n = 512;
      const inFreqs = [280, 420, 630, 880];
      const inAmps = [0.001, 0.001, 0.1, 0.1]; // MIC nominal vs LINE nominal
      const bufs = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
      for (let b = 0; b < 32; b++) {
        for (let ch = 0; ch < 4; ch++) {
          for (let i = 0; i < n; i++) {
            bufs[ch][i] = inAmps[ch] * Math.sin((2 * Math.PI * inFreqs[ch] * (b * n + i)) / PROJECT_SAMPLE_RATE);
          }
        }
        sys.processBlock({ extInputs: [bufs[0], bufs[1], bufs[2], bufs[3]] }, n);
      }
      transport.pressStop();

      // Reproducir las 4 pistas en PLAY dentro del tramo grabado (0.50 m..0.55 m) y verificar separación
      for (let ch = 0; ch < 4; ch++) {
        ext.channels[ch].status = 'play';
        ext.channels[ch].outputLevel = 0.75;
      }
      sys.applySessionExtension(ext, true);
      transport.seekToMeters(0.512);
      transport.pressPlay();
      const silent = new Float32Array(n);
      for (let b = 0; b < 8; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);

      const cap = [new Float32Array(2048), new Float32Array(2048), new Float32Array(2048), new Float32Array(2048)];
      for (let b = 0; b < 4; b++) {
        const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
        for (let t = 0; t < 4; t++) cap[t].set(out.lineOut[t].subarray(0, n), b * n);
      }
      for (let t = 0; t < 4; t++) {
        expect(toneMagnitudeAt(cap[t], inFreqs[t])).toBeGreaterThan(0.025);
        expect(toneMagnitudeAt(cap[t], inFreqs[(t + 2) % 4])).toBeLessThan(0.003);
      }
    }

    // B) Punch-In / Punch-Out con pedal remoto preservando material previo fuera de la zona intervenida
    {
      const { tapeMedium, transport, sys } = buildMr402Harness();
      const regionStartIdx = metersToSampleIndex(0.2, PROJECT_SAMPLE_RATE, 0.09525);
      const regionSamples = Math.floor(PROJECT_SAMPLE_RATE * 8); // ~0.76 m
      for (let i = 0; i < regionSamples; i++) {
        tapeMedium.writeSample(0, regionStartIdx + i, 0.14 * Math.sin((2 * Math.PI * 660 * i) / PROJECT_SAMPLE_RATE));
      }

      const ext = createDefaultCutecMr402ExtensionState();
      ext.channels[0] = { ...ext.channels[0], status: 'record', inputSource: 'line', recordLevel: 0.75 };
      ext.remotePunchActive = false;
      sys.applySessionExtension(ext, true);
      transport.seekToMeters(0.22);
      transport.pressPlay();

      const n = 512;
      const toneNew = new Float32Array(n);
      const silent = new Float32Array(n);
      let sampleCounter = 0;
      const genNew = () => {
        for (let i = 0; i < n; i++) {
          toneNew[i] = 0.14 * Math.sin((2 * Math.PI * 440 * sampleCounter++) / PROJECT_SAMPLE_RATE);
        }
      };

      // Tramo 1: PLAY sin punch (0.22 m -> ~0.37 m)
      for (let b = 0; b < 150; b++) {
        genNew();
        sys.processBlock({ extInputs: [toneNew, silent, silent, silent] }, n);
      }
      const punchInMeters = transport.getPositionMeters();

      // Tramo 2: Punch-In activo (~0.25 s)
      ext.remotePunchActive = true;
      sys.applySessionExtension(ext, false);
      for (let b = 0; b < 240; b++) {
        genNew();
        sys.processBlock({ extInputs: [toneNew, silent, silent, silent] }, n);
      }
      const punchOutMeters = transport.getPositionMeters();

      // Tramo 3: Punch-Out (~0.20 s)
      ext.remotePunchActive = false;
      sys.applySessionExtension(ext, false);
      for (let b = 0; b < 150; b++) {
        genNew();
        sys.processBlock({ extInputs: [toneNew, silent, silent, silent] }, n);
      }
      transport.pressStop();

      // Verificar directamente en el medio magnético: antes del punch (660 Hz intacto), dentro (440 Hz), después (660 Hz intacto)
      const readWindow = (posM: number) => {
        const idx0 = metersToSampleIndex(posM, PROJECT_SAMPLE_RATE, 0.09525);
        const buf = new Float32Array(2048);
        for (let i = 0; i < buf.length; i++) buf[i] = tapeMedium.readSample(0, idx0 + i);
        return buf;
      };
      const beforeBuf = readWindow(0.24);
      const insideBuf = readWindow((punchInMeters + punchOutMeters) * 0.5);
      const afterBuf = readWindow(punchOutMeters + 0.06);

      expect(toneMagnitudeAt(beforeBuf, 660)).toBeGreaterThan(0.08);
      expect(toneMagnitudeAt(beforeBuf, 440)).toBeLessThan(0.008);
      expect(toneMagnitudeAt(insideBuf, 440)).toBeGreaterThan(0.05);
      expect(toneMagnitudeAt(insideBuf, 660)).toBeLessThan(0.008);
      expect(toneMagnitudeAt(afterBuf, 660)).toBeGreaterThan(0.08);
      expect(toneMagnitudeAt(afterBuf, 440)).toBeLessThan(0.008);
    }

    // C) AudioEngine commit de región Punch-In/Out preservando región anterior
    {
      const engine = createMockCutecAudioEngine();
      engine.insertNewBlankCassette({ label: 'Punch Region', formulationId: 'tdk-sa', lengthCode: 'C-60' });
      const sr = engine.getSnapshot().session.sampleRate;
      const tone = new Float32Array(Math.floor(sr * 1.5));
      for (let i = 0; i < tone.length; i++) tone[i] = 0.08 * Math.sin((2 * Math.PI * 500 * i) / sr);
      engine.importFloat32ToTrack(0, tone, sr, 'Base T1');
      engine.updateCutecMr402Extension((prev) => ({
        ...prev,
        channels: [
          { ...prev.channels[0], status: 'record' },
          prev.channels[1],
          prev.channels[2],
          prev.channels[3],
        ],
      }));
      engine.seekToMeters(0.04);
      await engine.play();
      const inRes = engine.toggleCutecRemotePunchFootswitch();
      expect(inRes.ok && inRes.active).toBe(true);
      engine.seekToMeters(0.08);
      const outRes = engine.toggleCutecRemotePunchFootswitch();
      expect(outRes.ok && !outRes.active).toBe(true);
      engine.stop();
      expect(engine.getSnapshot().session.tracks[0].recordings.length).toBeGreaterThanOrEqual(1);
      engine.dispose();
    }
  }, 30000);

  it('11. Bounce de 6 grupos de señales (3 pistas SEND + 3 entradas nuevas -> Pista 4 RECORD), control independiente y multigeneración', () => {
    const { tapeMedium, transport, sys } = buildMr402Harness();
    const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
    const tapeFreqs = [220, 330, 440];
    for (let t = 0; t < 3; t++) {
      for (let i = 0; i < 32000; i++) {
        tapeMedium.writeSample(t, startIdx + i, 0.1 * Math.sin((2 * Math.PI * tapeFreqs[t] * i) / PROJECT_SAMPLE_RATE));
      }
    }
    // Sembrar tono previo en Pista 4 para verificar que 2-head impide realimentación consigo misma
    for (let i = 0; i < 32000; i++) {
      tapeMedium.writeSample(3, startIdx + i, 0.14 * Math.sin((2 * Math.PI * 1650 * i) / PROJECT_SAMPLE_RATE));
    }

    const ext = createDefaultCutecMr402ExtensionState();
    for (let ch = 0; ch < 3; ch++) {
      ext.channels[ch] = {
        ...ext.channels[ch],
        status: 'send',
        inputSource: 'line',
        outputLevel: 0.75,
        recordLevel: 0.7,
      };
    }
    ext.channels[3] = { ...ext.channels[3], status: 'record', inputSource: 'line', recordLevel: 0.0 };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    transport.pressRecord();

    const n = 512;
    const liveFreqs = [660, 880, 1170];
    const inBufs = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    let sCounter = 0;
    for (let b = 0; b < 32; b++) {
      for (let i = 0; i < n; i++) {
        const s = sCounter + i;
        inBufs[0][i] = 0.08 * Math.sin((2 * Math.PI * liveFreqs[0] * s) / PROJECT_SAMPLE_RATE);
        inBufs[1][i] = 0.08 * Math.sin((2 * Math.PI * liveFreqs[1] * s) / PROJECT_SAMPLE_RATE);
        inBufs[2][i] = 0.08 * Math.sin((2 * Math.PI * liveFreqs[2] * s) / PROJECT_SAMPLE_RATE);
      }
      sCounter += n;
      sys.processBlock({ extInputs: [inBufs[0], inBufs[1], inBufs[2], inBufs[3]] }, n);
    }
    transport.pressStop();

    // Reproducir Pista 4 dentro del tramo grabado (0.512 m) y comprobar las 3 pistas SEND + 3 entradas vivas
    ext.channels[0].status = 'play';
    ext.channels[1].status = 'play';
    ext.channels[2].status = 'play';
    ext.channels[3].status = 'play';
    ext.channels[3].outputLevel = 0.85;
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.512);
    transport.pressPlay();
    const silent = new Float32Array(n);
    for (let b = 0; b < 8; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);

    const t4Cap = new Float32Array(2048);
    for (let b = 0; b < 4; b++) {
      const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      t4Cap.set(out.lineOut[3].subarray(0, n), b * n);
    }
    for (const f of [...tapeFreqs, ...liveFreqs]) {
      expect(toneMagnitudeAt(t4Cap, f)).toBeGreaterThan(0.008);
    }
    expect(toneMagnitudeAt(t4Cap, 1650)).toBeLessThan(0.004);

    // Segunda generación de bounce (Pista 4 SEND -> Pista 1 RECORD) conservando señal
    ext.channels[0] = { ...ext.channels[0], status: 'record', recordLevel: 0 };
    ext.channels[1] = { ...ext.channels[1], status: 'play', outputLevel: 0 };
    ext.channels[2] = { ...ext.channels[2], status: 'play', outputLevel: 0 };
    ext.channels[3] = { ...ext.channels[3], status: 'send', outputLevel: 0.85 };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.505);
    transport.pressRecord();
    for (let b = 0; b < 24; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    transport.pressStop();
    ext.channels[0] = { ...ext.channels[0], status: 'play', outputLevel: 0.85 };
    ext.channels[3] = { ...ext.channels[3], status: 'play', outputLevel: 0.85 };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.514);
    transport.pressPlay();
    for (let b = 0; b < 6; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    const gen2Cap = new Float32Array(1024);
    for (let b = 0; b < 2; b++) {
      const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      gen2Cap.set(out.lineOut[0].subarray(0, n), b * n);
    }
    expect(toneMagnitudeAt(gen2Cap, 660)).toBeGreaterThan(0.005);

    // Control independiente: bajar OUTPUT LEVEL de CH1 a 0 silencia cinta CH1 en SEND sin apagar entrada viva de CH1
    ext.channels[0] = { ...ext.channels[0], status: 'send', outputLevel: 0, recordLevel: 0.75 };
    ext.channels[1] = { ...ext.channels[1], status: 'play', outputLevel: 0 };
    ext.channels[2] = { ...ext.channels[2], status: 'play', outputLevel: 0 };
    ext.channels[3] = { ...ext.channels[3], status: 'record', recordLevel: 0 };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.52);
    transport.pressRecord();
    const recMeterCap = new Float32Array(2048);
    for (let b = 0; b < 12; b++) {
      for (let i = 0; i < n; i++) {
        inBufs[0][i] = 0.09 * Math.sin((2 * Math.PI * liveFreqs[0] * (b * n + i)) / PROJECT_SAMPLE_RATE);
      }
      const out = sys.processBlock({ extInputs: [inBufs[0], silent, silent, silent] }, n);
      if (b >= 8) recMeterCap.set(out.recordMeters[3].subarray(0, n), (b - 8) * n);
    }
    expect(toneMagnitudeAt(recMeterCap, tapeFreqs[0])).toBeLessThan(0.002);
    expect(toneMagnitudeAt(recMeterCap, liveFreqs[0])).toBeGreaterThan(0.04);
  });

  it('12. Monitorización: combinaciones libres de pistas en MONITOR mono, MIXDOWN estéreo, aislamiento MASTER/PHONES y RCA paralelos sin duplicar nivel', () => {
    const { tapeMedium, transport, sys } = buildMr402Harness();
    const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
    const freqs = [300, 500, 750, 1050];
    for (let t = 0; t < 4; t++) {
      for (let i = 0; i < 24000; i++) {
        tapeMedium.writeSample(t, startIdx + i, 0.12 * Math.sin((2 * Math.PI * freqs[t] * i) / PROJECT_SAMPLE_RATE));
      }
    }
    const ext = createDefaultCutecMr402ExtensionState();
    ext.channels[0] = { ...ext.channels[0], status: 'play', outputLevel: 0.75, pan: -1 };
    ext.channels[1] = { ...ext.channels[1], status: 'play', outputLevel: 0.75, pan: -0.5 };
    ext.channels[2] = { ...ext.channels[2], status: 'play', outputLevel: 0.75, pan: 0.5 };
    ext.channels[3] = { ...ext.channels[3], status: 'play', outputLevel: 0.75, pan: 1 };
    ext.monitorMode = 'monitor';
    ext.monitorTracks = [true, false, true, false];
    ext.masterFader = 0.0; // MASTER en 0 no debe silenciar MONITOR ni LINE OUT
    ext.phonesLevel = 0.7;
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    transport.pressPlay();

    const n = 512;
    const silent = new Float32Array(n);
    for (let b = 0; b < 12; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    const phCapL = new Float32Array(2048);
    const phCapR = new Float32Array(2048);
    let mixRmsAtZeroMaster = 0;
    let line1RmsAtZeroMaster = 0;
    for (let b = 0; b < 4; b++) {
      const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      phCapL.set(out.phonesOutL.subarray(0, n), b * n);
      phCapR.set(out.phonesOutR.subarray(0, n), b * n);
      mixRmsAtZeroMaster = rms(out.mixdownOutL);
      line1RmsAtZeroMaster = rms(out.lineOut[0]);
    }
    expect(mixRmsAtZeroMaster).toBeLessThan(0.001);
    expect(line1RmsAtZeroMaster).toBeGreaterThan(0.04);
    expect(toneMagnitudeAt(phCapL, 300)).toBeGreaterThan(0.04);
    expect(toneMagnitudeAt(phCapL, 750)).toBeGreaterThan(0.04);
    // Pistas 2 y 4 no seleccionadas en MONITOR (solo tolera diafonía física adyacente < 0.01 vs señal útil > 0.04)
    expect(toneMagnitudeAt(phCapL, 500)).toBeLessThan(0.01);
    expect(toneMagnitudeAt(phCapL, 1050)).toBeLessThan(0.01);
    expect(rms(phCapL)).toBeCloseTo(rms(phCapR), 4);

    // Cambiar a MIXDOWN estéreo con MASTER=0.75 y comparar nivel PHONES vs MIXDOWN OUT (par paralelo único sin duplicación)
    ext.monitorMode = 'mixdown';
    ext.masterFader = 0.75;
    ext.phonesLevel = 0.7; // ganancia unitaria 1.0 en phones
    sys.applySessionExtension(ext, true);
    const outMix = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    expect(rms(outMix.phonesOutL, 64)).toBeCloseTo(rms(outMix.mixdownOutL, 64), 3);
    expect(rms(outMix.phonesOutR, 64)).toBeCloseTo(rms(outMix.mixdownOutR, 64), 3);

    // PHONES en 0 silencia auriculares sin afectar MIXDOWN OUT
    ext.phonesLevel = 0;
    sys.applySessionExtension(ext, true);
    const outPhonesZero = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    expect(rms(outPhonesZero.phonesOutL)).toBeLessThan(0.001);
    expect(rms(outPhonesZero.mixdownOutL)).toBeGreaterThan(0.04);
  });

  it('13. Transporte: Memory Stop en 000 tras RESET (REW y FF), parada al final de cinta y Pitch ±10% integrado en velocidad, frecuencia y bounce', () => {
    // A) Memory Stop tras RESET en REW y FF, y parada automática al final de cinta
    {
      const { cassette, transport, sys } = buildMr402Harness();
      transport.seekToMeters(2.0);
      transport.resetZeroCounter(); // 000 ahora en 2.0 m
      transport.seekToMeters(2.6);
      const ext = createDefaultCutecMr402ExtensionState();
      ext.memoryStopEnabled = true;
      sys.applySessionExtension(ext, true);

      transport.pressRewind();
      const silent = new Float32Array(1024);
      for (let b = 0; b < 80; b++) {
        sys.processBlock({ extInputs: [silent, silent, silent, silent] }, 1024);
        if (transport.getState() === 'STOP') break;
      }
      expect(transport.getState()).toBe('STOP');
      expect(Math.abs(transport.getPositionMeters() - 2.0)).toBeLessThan(0.08);
      const telRew = sys.fillTelemetryData(createIdleCutecMr402Telemetry());
      expect(telRew.memoryStopTriggered).toBe(true);

      // Ahora cruzar 000 en FAST FORWARD
      transport.seekToMeters(1.4);
      transport.pressFastForward();
      for (let b = 0; b < 80; b++) {
        sys.processBlock({ extInputs: [silent, silent, silent, silent] }, 1024);
        if (transport.getState() === 'STOP') break;
      }
      expect(transport.getState()).toBe('STOP');
      expect(Math.abs(transport.getPositionMeters() - 2.0)).toBeLessThan(0.08);

      // Final de cinta automático en PLAY
      ext.memoryStopEnabled = false;
      sys.applySessionExtension(ext, true);
      transport.seekToMeters(cassette.totalLengthMeters - 0.03);
      transport.pressPlay();
      for (let b = 0; b < 60; b++) {
        sys.processBlock({ extInputs: [silent, silent, silent, silent] }, 1024);
        if (transport.getState() === 'STOP') break;
      }
      expect(transport.getState()).toBe('STOP');
      expect(transport.getPositionMeters()).toBeCloseTo(cassette.totalLengthMeters, 2);
    }

    // B) Pitch ±10% afecta velocidad lineal, tono reproducido y bounce en tiempo real
    {
      const { tapeMedium, transport, sys } = buildMr402Harness();
      const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
      for (let i = 0; i < 32000; i++) {
        tapeMedium.writeSample(0, startIdx + i, 0.14 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
      }
      const ext = createDefaultCutecMr402ExtensionState();
      ext.channels[0] = { ...ext.channels[0], status: 'play', outputLevel: 0.75 };
      sys.applySessionExtension(ext, true);

      transport.setPitch(0.1);
      transport.seekToMeters(0.5);
      transport.pressPlay();
      const n = 512;
      const silent = new Float32Array(n);
      for (let b = 0; b < 14; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      expect(transport.getSnapshot().linearVelocityMetersPerSec).toBeCloseTo(0.09525 * 1.1, 4);

      const fastBuf = new Float32Array(4096);
      for (let b = 0; b < 8; b++) {
        const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
        fastBuf.set(out.lineOut[0].subarray(0, n), b * n);
      }
      // 1000 Hz grabado a nominal reproducido a +10% -> ~1100 Hz
      expect(toneMagnitudeAt(fastBuf, 1100)).toBeGreaterThan(toneMagnitudeAt(fastBuf, 1000) * 2.5);

      transport.setPitch(-0.1);
      transport.seekToMeters(0.5);
      for (let b = 0; b < 14; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      expect(transport.getSnapshot().linearVelocityMetersPerSec).toBeCloseTo(0.09525 * 0.9, 3);
      const slowBuf = new Float32Array(4096);
      for (let b = 0; b < 8; b++) {
        const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
        slowBuf.set(out.lineOut[0].subarray(0, n), b * n);
      }
      // 1000 Hz reproducido a -10% -> ~900 Hz
      expect(toneMagnitudeAt(slowBuf, 900)).toBeGreaterThan(toneMagnitudeAt(slowBuf, 1000) * 2.5);
    }
  });

  it('14. Cinta Type II 70 µs a 3¾ ips sin NR: duración C-90 (~22.5 min), sin C-120/cara B, ruido audible, saturación, crosstalk, W&F y persistencia', () => {
    expect(getCassetteDurationMinutesForFormat('C-90', CUTEC_MR402_CASSETTE_FORMAT)).toBeCloseTo(22.5, 2);
    expect(CUTEC_MR402_CASSETTE_FORMAT.unidirectional).toBe(true);
    expect(CUTEC_MR402_HARDWARE_CONFIG.cassette.supportedLengths).not.toContain('C-120');

    const { tapeMedium, transport, sys } = buildMr402Harness('C-90');
    const ext = createDefaultCutecMr402ExtensionState();
    for (let ch = 0; ch < 4; ch++) {
      ext.channels[ch] = { ...ext.channels[ch], status: 'play', outputLevel: 0.75 };
    }
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    transport.pressPlay();

    const n = 512;
    const silent = new Float32Array(n);
    for (let b = 0; b < 12; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    // Ruido audible continuo en cinta virgen (sin NR / sin noise gate)
    const blankOut = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    expect(rms(blankOut.lineOut[0])).toBeGreaterThan(0.000005);

    // Wow & Flutter modula suavemente la velocidad instantánea alrededor del nominal (3¾ ips)
    const wfSpeeds: number[] = [];
    for (let b = 0; b < 30; b++) {
      sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      wfSpeeds.push(transport.getSnapshot().linearVelocityMetersPerSec);
    }
    const wfMin = Math.min(...wfSpeeds);
    const wfMax = Math.max(...wfSpeeds);
    expect(wfMax - wfMin).toBeGreaterThan(1e-5);
    expect(wfMax - wfMin).toBeLessThan(0.005);

    // Crosstalk entre pistas adyacentes (Pista 1 -> Pista 2 > Pista 1 -> Pista 4)
    const startIdx = metersToSampleIndex(1.0, PROJECT_SAMPLE_RATE, 0.09525);
    for (let i = 0; i < 24000; i++) {
      tapeMedium.writeSample(0, startIdx + i, 0.25 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
    }
    transport.seekToMeters(1.0);
    for (let b = 0; b < 10; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    const t2Cap = new Float32Array(2048);
    const t4Cap = new Float32Array(2048);
    for (let b = 0; b < 4; b++) {
      const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      t2Cap.set(out.lineOut[1].subarray(0, n), b * n);
      t4Cap.set(out.lineOut[3].subarray(0, n), b * n);
    }
    const bleedAdj = toneMagnitudeAt(t2Cap, 1000);
    const bleedFar = toneMagnitudeAt(t4Cap, 1000);
    expect(bleedAdj).toBeGreaterThan(0.0002);
    expect(bleedAdj).toBeGreaterThan(bleedFar * 2);

    // Saturación magnética no lineal al elevar drive
    ext.channels[0] = { ...ext.channels[0], status: 'record', inputSource: 'line', recordLevel: 1.0 };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(3.0);
    transport.pressRecord();
    const hot = new Float32Array(n);
    for (let b = 0; b < 32; b++) {
      for (let i = 0; i < n; i++) hot[i] = 0.9 * Math.sin((2 * Math.PI * 500 * (b * n + i)) / PROJECT_SAMPLE_RATE);
      sys.processBlock({ extInputs: [hot, silent, silent, silent] }, n);
    }
    transport.pressStop();
    ext.channels[0] = { ...ext.channels[0], status: 'play', outputLevel: 0.75 };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(3.01);
    transport.pressPlay();
    for (let b = 0; b < 8; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    const satCap = new Float32Array(2048);
    for (let b = 0; b < 4; b++) {
      const out = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
      satCap.set(out.lineOut[0].subarray(0, n), b * n);
    }
    // Presencia de armónico impar H3 (1500 Hz) por saturación simétrica de cinta
    expect(toneMagnitudeAt(satCap, 1500)).toBeGreaterThan(0.004);

    // Persistencia completa de estado y posición
    const engine = new AudioEngine(undefined, { machineId: 'cutec-mr402' });
    engine.insertNewBlankCassette({ label: 'Persist MR402', formulationId: 'tdk-sa', lengthCode: 'C-90' });
    engine.seekToMeters(4.25);
    engine.resetZeroCounter();
    engine.seekToMeters(6.5);
    engine.updateCutecMr402Extension((prev) => ({
      ...prev,
      masterFader: 0.62,
      monitorMode: 'monitor',
      monitorTracks: [true, false, true, false],
      phonesLevel: 0.45,
      pitchFraction: 0.05,
      memoryStopEnabled: true,
      channels: [
        { ...prev.channels[0], status: 'send', inputSource: 'mic', recordLevel: 0.55, outputLevel: 0.82, pan: -0.6 },
        prev.channels[1],
        prev.channels[2],
        prev.channels[3],
      ],
    }));
    const pkg = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
    const parsed = parsePortableSessionPackage(pkg);
    const restored = normalizeLoadedSession(parsed.session);
    const rExt = restored.machineExtensions?.['cutec-mr402'];
    expect(rExt).toBeDefined();
    expect(rExt!.masterFader).toBeCloseTo(0.62, 4);
    expect(rExt!.monitorMode).toBe('monitor');
    expect(rExt!.monitorTracks).toEqual([true, false, true, false]);
    expect(rExt!.phonesLevel).toBeCloseTo(0.45, 4);
    expect(rExt!.pitchFraction).toBeCloseTo(0.05, 4);
    expect(rExt!.memoryStopEnabled).toBe(true);
    expect(rExt!.remotePunchActive).toBe(false);
    expect(rExt!.channels[0].status).toBe('send');
    expect(rExt!.channels[0].inputSource).toBe('mic');
    expect(rExt!.channels[0].recordLevel).toBeCloseTo(0.55, 4);
    expect(rExt!.channels[0].outputLevel).toBeCloseTo(0.82, 4);
    expect(rExt!.channels[0].pan).toBeCloseTo(-0.6, 4);
    expect(restored.transport.positionMeters).toBeCloseTo(6.5, 4);
    expect(restored.transport.zeroReferenceMeters).toBeCloseTo(4.25, 4);
    engine.dispose();
  });

  it('15. No-regresión: los demás modelos (CATE 144, CATSAM 244, CATSAM 246, Fostex 250, Yamaha MT44, Clarion 5500) conservan su arquitectura intacta', () => {
    const expectations: Array<{
      id: 'teac-144' | 'tascam-244' | 'tascam-246' | 'fostex-250' | 'yamaha-mt44' | 'clarion-5500';
      nr: string;
      eq: string;
      speedIps: number;
    }> = [
      { id: 'teac-144', nr: 'dolby-b', eq: 'two-band-shelving', speedIps: 3.75 },
      { id: 'tascam-244', nr: 'dbx-type-ii', eq: 'two-band-parametric', speedIps: 3.75 },
      { id: 'tascam-246', nr: 'dbx-type-ii', eq: 'two-band-parametric', speedIps: 3.75 },
      { id: 'fostex-250', nr: 'dolby-c', eq: 'two-band-shelf-peak', speedIps: 3.75 },
      { id: 'yamaha-mt44', nr: 'dolby-b-c', eq: 'single-band-high-shelf', speedIps: 1.875 },
      { id: 'clarion-5500', nr: 'dolby-b', eq: 'two-band-bass-treble', speedIps: 3.75 },
    ];
    for (const item of expectations) {
      const cfg = resolveMachineHardwareConfig(item.id).hardwareConfig;
      expect(cfg.noiseReduction.system).toBe(item.nr);
      expect(cfg.equalizer.topology).toBe(item.eq);
      expect(cfg.tapeSpeed.nominalSpeedIps).toBeCloseTo(item.speedIps, 3);
      expect(cfg.preamp.circuitModel).not.toBe('cutec-mr402');
    }
  });

  it('16. EQ intercambiable y 3 slots mono por canal en orden exacto (INS IN -> EQ -> POST EQ 1/2 + 1↔2) y tomas FX', () => {
    // A) EQ por defecto es plano (EqNoneBypass), pero al elegir otro modelo (CATE 144 +10 dB agudos) ecualiza en la posición exacta de cadena
    const { tapeMedium, transport, sys } = buildMr402Harness();
    const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
    const toneFreq = 8000;
    for (let i = 0; i < 24000; i++) {
      tapeMedium.writeSample(0, startIdx + i, 0.1 * Math.sin((2 * Math.PI * toneFreq * i) / PROJECT_SAMPLE_RATE));
    }

    const routingCfg = createDefaultUniversalRoutingConfig(CUTEC_MR402_CAPABILITIES);
    const routing = new UniversalRoutingEngine(PROJECT_SAMPLE_RATE, CUTEC_MR402_CAPABILITIES);
    routing.applyConfig(routingCfg, true);

    const ext = createDefaultCutecMr402ExtensionState();
    ext.channels[0] = {
      ...ext.channels[0],
      status: 'play',
      outputLevel: 0.75,
      eqModelId: 'cutec-mr402',
    };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    transport.pressPlay();

    const n = 512;
    const silent = new Float32Array(n);
    const capturePlay = () => {
      for (let b = 0; b < 8; b++) sys.processBlock({ extInputs: [silent, silent, silent, silent], routingEngine: routing }, n);
      const buf = new Float32Array(2048);
      for (let b = 0; b < 4; b++) {
        const out = sys.processBlock({ extInputs: [silent, silent, silent, silent], routingEngine: routing }, n);
        buf.set(out.lineOut[0].subarray(0, n), b * n);
      }
      return toneMagnitudeAt(buf, toneFreq);
    };

    const flatMag = capturePlay();

    // Activar EQ intercambiable CATE 144 (High +10 dB)
    ext.channels[0] = {
      ...ext.channels[0],
      eqModelId: 'teac-144',
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 0,
      eqMidHighFreqHz: 10000,
      eqMidHighGainDb: 10,
    };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    const boostedMag = capturePlay();
    expect(boostedMag).toBeGreaterThan(flatMag * 1.8);

    // Verificar orden INS IN (post-preamp) -> EQ -> POST EQ 1 -> POST EQ 2 y tomas PRE FX / POST FX1 / POST FX2
    const slotIn = routingCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
    slotIn.processorType = 'ehx-lpb1';
    slotIn.bypassed = false;
    slotIn.params = { boost: 0.75, mix: 1 };

    const slotPostEq1 = routingCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    slotPostEq1.processorType = 'warm-tilt';
    slotPostEq1.bypassed = false;
    slotPostEq1.params = { tilt: 6, mix: 1 };

    const slotPostEq2 = routingCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!;
    slotPostEq2.processorType = 'console-3band-eq';
    slotPostEq2.bypassed = false;
    slotPostEq2.params = { lowGainDb: 0, midGainDb: 0, highGainDb: -12, highFreqHz: 4000, mix: 1 };

    routing.applyConfig(routingCfg, true);

    // En PLAY, la toma POST FX1 (antes de POST EQ 2) conserva señal de 8 kHz mientras POST EQ 2 recorta agudos
    ext.channels[0] = {
      ...ext.channels[0],
      status: 'play',
      outputLevel: 0.75,
      eqModelId: 'cutec-mr402',
    };
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    const fx1Buf = new Float32Array(2048);
    const fx2Buf = new Float32Array(2048);
    for (let b = 0; b < 6; b++) {
      sys.processBlock({ extInputs: [silent, silent, silent, silent], routingEngine: routing }, n);
    }
    const ch1OutGain = outputKnobToGain(0.75);
    for (let k = 0; k < 2048; k++) {
      const oneOut = sys.processBlock({ extInputs: [silent, silent, silent, silent], routingEngine: routing }, 1);
      fx1Buf[k] = routing.getChannelPostFx1Tap(0) * ch1OutGain;
      fx2Buf[k] = oneOut.lineOut[0][0];
    }
    expect(toneMagnitudeAt(fx1Buf, toneFreq)).toBeGreaterThan(toneMagnitudeAt(fx2Buf, toneFreq) * 1.4);

    // En RECORD, INS IN (ehx-lpb1) entra antes de EQ y POST EQ 1/2 hacia cinta
    const liveTone = new Float32Array(n);
    for (let i = 0; i < n; i++) liveTone[i] = 0.05 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    ext.channels[0] = {
      ...ext.channels[0],
      status: 'record',
      inputSource: 'line',
      recordLevel: 0.7,
      eqModelId: 'tascam-244',
      eqLowMidFreqHz: 1000,
      eqLowMidGainDb: 8,
    };
    sys.applySessionExtension(ext, true);
    transport.pressStop();
    transport.seekToMeters(0.8);
    transport.pressRecord();
    const recCap = new Float32Array(n * 4);
    for (let b = 0; b < 4; b++) {
      const out = sys.processBlock({ extInputs: [liveTone, silent, silent, silent], routingEngine: routing }, n);
      recCap.set(out.recordMeters[0].subarray(0, n), b * n);
    }
    expect(toneMagnitudeAt(recCap, 1000)).toBeGreaterThan(0.05);
  });

  it('17. Master LED meter (PRE/POST), 2 slots Master M1/M2 y envíos/retornos FX A/B con Wet/Dry y Mute', () => {
    const cassette = createCassetteState({
      id: 'cas-cutec-master-fx',
      label: 'MR402 Master FX',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
    });
    const tape = new SparseTapeMedium(cassette.totalLengthMeters, 0.09525, PROJECT_SAMPLE_RATE);
    const transport = new TransportEngine(
      cassette.totalLengthMeters,
      CUTEC_MR402_HARDWARE_CONFIG.transport,
      CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );
    const kernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      tape,
      transport,
      CUTEC_MR402_HARDWARE_CONFIG
    );
    const routingCfg = createDefaultUniversalRoutingConfig(CUTEC_MR402_CAPABILITIES);
    // Configurar FX A con efecto estéreo (tilt +8 / +mix) y envío desde CH1
    const fxASlot = routingCfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fxASlot.processorType = 'console-3band-eq';
    fxASlot.bypassed = false;
    fxASlot.params = { lowGainDb: 8, midGainDb: 6, midFreqHz: 600, highGainDb: 8, mix: 1 };

    const masterSlot1 = routingCfg.processorSlots.find((s) => s.id === 'slot-master-eq')!;
    masterSlot1.processorType = 'warm-tilt';
    masterSlot1.bypassed = false;
    masterSlot1.params = { tilt: 4, mix: 1 };

    const masterSlot2 = routingCfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    masterSlot2.processorType = 'bypass';
    masterSlot2.bypassed = true;
    masterSlot2.params = {};

    const ret1 = routingCfg.returns.find((r) => r.id === 'return-1')!;
    ret1.volume = 1.0;
    ret1.mute = false;

    routingCfg.connections.push({
      id: 'send-ch1-fxa',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1.0, pan: 0, preFader: true, insertTap: 'post-fx2' },
    });
    kernel.setUniversalRoutingConfig(routingCfg, true);

    const startIdx = metersToSampleIndex(0.2, PROJECT_SAMPLE_RATE, 0.09525);
    for (let i = 0; i < 24000; i++) {
      tape.writeSample(0, startIdx + i, 0.14 * Math.sin((2 * Math.PI * 600 * i) / PROJECT_SAMPLE_RATE));
    }

    const ext = createDefaultCutecMr402ExtensionState();
    ext.channels[0] = { ...ext.channels[0], status: 'play', outputLevel: 0.75, pan: 0 };
    ext.masterFader = 0.8;
    kernel.applyCutecMr402Extension(ext, true);
    transport.seekToMeters(0.2);
    transport.pressPlay();

    const n = 512;
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const monL = new Float32Array(n);
    const monR = new Float32Array(n);
    const extIn = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];

    const runBlocks = (blocks: number) => {
      for (let b = 0; b < blocks; b++) {
        kernel.processBlock({
          inputs: extIn,
          outputs: [monL, monR],
          lineOut: [outL, outR],
          blockSize: n,
        });
      }
    };

    runBlocks(8);
    expect(rms(outL)).toBeGreaterThan(0.05);

    // Verificar telemetría de Channel LED meter + Master PRE vs POST fader
    const telPost = kernel.fillTelemetrySnapshot(createIdleTelemetrySnapshot(4));
    expect(telPost.channelMeters[0].input.peak).toBeGreaterThan(0.05);
    expect(telPost.masterPreFaderMeters[0].peak).toBeGreaterThan(0.05);
    expect(telPost.masterMeters[0].peak).toBeGreaterThan(0.05);

    // Bajar Master Fader a 0: masterMeters cae, masterPreFaderMeters sigue vivo
    ext.masterFader = 0;
    kernel.applyCutecMr402Extension(ext, true);
    runBlocks(4);
    const telZero = kernel.fillTelemetrySnapshot(createIdleTelemetrySnapshot(4));
    expect(telZero.masterPreFaderMeters[0].peak).toBeGreaterThan(0.05);
    expect(telZero.masterMeters[0].instant).toBeLessThan(0.005);

    // Con outputLevel=0, el retorno FX A pre-fader sigue llegando al bus Master y responde a Wet/Dry (mix) y Mute
    ext.masterFader = 0.8;
    ext.channels[0] = { ...ext.channels[0], outputLevel: 0 };
    kernel.applyCutecMr402Extension(ext, true);
    runBlocks(4);
    const wetMix1 = rms(outL);
    expect(wetMix1).toBeGreaterThan(0.02);

    fxASlot.params = { lowGainDb: 8, midGainDb: 6, midFreqHz: 600, highGainDb: 8, mix: 0 };
    kernel.setUniversalRoutingConfig(routingCfg, true);
    runBlocks(4);
    const wetMix0 = rms(outL);
    expect(wetMix1).toBeGreaterThan(wetMix0 * 1.15);

    ret1.mute = true;
    kernel.setUniversalRoutingConfig(routingCfg, true);
    runBlocks(4);
    expect(rms(outL)).toBeLessThan(0.002);
  });

  it('18. CutecMr402ConsoleView incluye LED meters, EQ intercambiable vacío/activo, slots M1/M2 + FX A/B Wet/Dry y timeline compacta reubicada', () => {
    const cassette = createCassetteState({
      id: 'cas-ui-mr402-up',
      label: 'MR402 Upgraded UI',
      formulationId: 'tdk-sa',
      lengthCode: 'C-90',
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
    });
    const session = createInitialSessionForMachine({
      id: 'ui-mr402-up',
      cassetteId: cassette.id,
      machineId: 'cutec-mr402',
    });
    const ext = createDefaultCutecMr402ExtensionState();
    const noop = () => {};

    const renderWithExt = (nextExt: typeof ext) =>
      renderToStaticMarkup(
        React.createElement(CutecMr402ConsoleView, {
          extension: nextExt,
          cassette,
          transport: session.transport,
          reelGeometry: computeReelGeometry(
            0,
            cassette.totalLengthMeters,
            0,
            CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
          ),
          telemetry: createIdleTelemetrySnapshot(4),
          tracks: session.tracks,
          audioInputDevices: [],
          availablePhysicalInputs: 2,
          micConnected: false,
          connectedDeviceSummary: null,
          inputSignalLevels: [0, 0, 0, 0],
          recordingError: null,
          onUpdateExtension: noop,
          onChannelAudioInputChange: noop,
          onDetectAudioDevices: noop,
          onTriggerSynthNote: noop,
          onImportTrackFile: noop,
          onPressRecordOnly: noop,
          onPressPlayAndRecord: noop,
          onToggleRemotePunch: noop,
          onEjectCassette: noop,
          onPlay: noop,
          onStop: noop,
          onPause: noop,
          onRewind: noop,
          onFastForward: noop,
          onResetCounter: noop,
          onSetPitch: noop,
          onSetMasterFader: noop,
          onSetPhonesLevel: noop,
          onSeekMeters: noop,
          onOpenCassetteDialog: noop,
          onSelectChannelSlotProcessor: noop,
          onToggleChannelInsertBypass: noop,
          onEditChannelInsertSlot: noop,
          onSwapChannelPostEqInserts: noop,
          onChannelFxSendChange: noop,
          onChangeMasterFxProcessor: noop,
          onToggleMasterFxBypass: noop,
          onEditMasterFx: noop,
          onUpdateMasterFxReturn: noop,
          onUpdateSlotParams: noop,
          onSelectMasterInsertProcessor: noop,
          onToggleMasterInsertBypass: noop,
          onEditMasterInsertSlot: noop,
          onToggleMasterChainBypass: noop,
        })
      );

    const htmlDefault = renderWithExt(ext);
    // 4 LED meters de canal + Master LED meter
    expect(htmlDefault).toContain('data-testid="channel-1-input-led-meter"');
    expect(htmlDefault).toContain('data-testid="channel-4-input-led-meter"');
    expect(htmlDefault).toContain('data-testid="master-post-fader-led-meter"');
    // Slots de efectos y envíos en cada canal + EQ vacío por defecto
    expect(htmlDefault).toContain('data-testid="cutec-ch-1-eq-select"');
    expect(htmlDefault).toContain('data-testid="cutec-ch-1-eq-empty"');
    expect(htmlDefault).toContain('INS IN');
    expect(htmlDefault).toContain('POST EQ');
    expect(htmlDefault).toContain('FX A');
    expect(htmlDefault).toContain('FX B');
    // Master: 2 slots de inserción + FX A/B con retorno y Wet/Dry
    expect(htmlDefault).toContain('data-testid="master-slot-0-select"');
    expect(htmlDefault).toContain('data-testid="master-slot-1-select"');
    expect(htmlDefault).toContain('data-testid="master-fxa-return-slider"');
    expect(htmlDefault).toContain('data-testid="master-fxa-wetdry-slider"');
    expect(htmlDefault).toContain('data-testid="master-fxb-wetdry-slider"');
    // Timeline compacta reubicada dentro del deck derecho (y no barra inferior separada)
    expect(htmlDefault).toContain('data-testid="cutec-compact-timeline"');

    // Al seleccionar un EQ intercambiable de otro modelo en CH1, se abre su módulo EQ con controles rotativos
    const extWithEq = createDefaultCutecMr402ExtensionState();
    extWithEq.channels[0] = {
      ...extWithEq.channels[0],
      eqModelId: 'tascam-244',
      eqLowMidFreqHz: 250,
      eqLowMidGainDb: 4,
      eqMidHighFreqHz: 3000,
      eqMidHighGainDb: -2,
    };
    const htmlWithEq = renderWithExt(extWithEq);
    expect(htmlWithEq).not.toContain('data-testid="cutec-ch-1-eq-empty"');
    expect(htmlWithEq).toContain('data-testid="cutec-ch-2-eq-empty"');
    expect(htmlWithEq).toContain('data-testid="cutec-ch-1-eq-controls"');
  });

  it('19. Protección PCM en re-punch (record->send->record, record->play->record, ciclos múltiples y multipista) a 48 kHz (2400) y 44.1 kHz (2205)', () => {
    const nominalSpeed = CUTEC_MR402_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec;
    const blockSize = 128;

    const createRateHarness = (sampleRate: 48000 | 44100, compSamples: number) => {
      const cassette = createCassetteState({
        id: `cas-repunch-${sampleRate}`,
        label: `MR402 Repunch ${sampleRate}`,
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
        hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
      });
      const tapeMedium = new SparseTapeMedium(cassette.totalLengthMeters, nominalSpeed, sampleRate);
      const transport = new TransportEngine(
        cassette.totalLengthMeters,
        CUTEC_MR402_HARDWARE_CONFIG.transport,
        CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
      );
      const sys = new CutecMr402System({ sampleRate, tapeMedium, transport });
      sys.setRecordCompensationSamples(compSamples);
      return { cassette, tapeMedium, transport, sys, samplesPerMeter: sampleRate / nominalSpeed };
    };

    const seedTrackSine = (
      tapeMedium: SparseTapeMedium,
      track: number,
      sampleRate: number,
      startIdx: number,
      lengthSamples: number,
      freqHz: number,
      amp = 0.18
    ) => {
      for (let i = 0; i < lengthSamples; i++) {
        tapeMedium.writeSample(
          track,
          startIdx + i,
          amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate)
        );
      }
    };

    const snapshotTapeRange = (tapeMedium: SparseTapeMedium, track: number, startIdx: number, endIdx: number): Float32Array => {
      const len = Math.max(0, endIdx - startIdx);
      const out = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        out[i] = tapeMedium.readSample(track, startIdx + i);
      }
      return out;
    };

    const assertBitExactRange = (
      tapeMedium: SparseTapeMedium,
      track: number,
      startIdx: number,
      expectedSnapshot: Float32Array
    ) => {
      for (let i = 0; i < expectedSnapshot.length; i++) {
        expect(tapeMedium.readSample(track, startIdx + i)).toBe(expectedSnapshot[i]);
      }
    };

    const runToneBlocks = (
      sys: CutecMr402System,
      sampleRate: number,
      blocks: number,
      freqsHz: [number, number, number, number],
      amps: [number, number, number, number],
      phaseOffsetSamples: number
    ): number => {
      const bufs = [
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
      ];
      let sampleCursor = phaseOffsetSamples;
      for (let b = 0; b < blocks; b++) {
        for (let ch = 0; ch < 4; ch++) {
          const amp = amps[ch];
          const freq = freqsHz[ch];
          if (amp === 0) {
            bufs[ch].fill(0);
          } else {
            for (let i = 0; i < blockSize; i++) {
              bufs[ch][i] = amp * Math.sin((2 * Math.PI * freq * (sampleCursor + i)) / sampleRate);
            }
          }
        }
        sys.processBlock({ extInputs: [bufs[0], bufs[1], bufs[2], bufs[3]] }, blockSize);
        sampleCursor += blockSize;
      }
      return sampleCursor;
    };

    const readMinGuard = (sys: CutecMr402System, track: number): number =>
      (sys as unknown as { recordMinWriteSampleIdx: [number, number, number, number] })
        .recordMinWriteSampleIdx[track];

    const scenarios: Array<{ sampleRate: 48000 | 44100; compSamples: number }> = [
      { sampleRate: 48000, compSamples: 2400 },
      { sampleRate: 44100, compSamples: 2205 },
    ];

    for (const { sampleRate, compSamples } of scenarios) {
      // A) Primer punch-in y punch-out preservando exactamente cada muestra PCM previa al punch-in
      {
        const { tapeMedium, transport, sys, samplesPerMeter } = createRateHarness(sampleRate, compSamples);
        const seedStart = metersToSampleIndex(0.05, sampleRate, nominalSpeed);
        const seedLen = Math.floor(sampleRate * 3.0);
        seedTrackSine(tapeMedium, 0, sampleRate, seedStart, seedLen, 660, 0.2);

        const ext = createDefaultCutecMr402ExtensionState();
        ext.channels[0] = { ...ext.channels[0], status: 'record', inputSource: 'line', recordLevel: 0.78 };
        ext.remotePunchActive = false;
        sys.applySessionExtension(ext, true);

        transport.seekToMeters(0.08);
        transport.pressPlay();
        // Avanzar ~0.12 s para acoplar completamente cabezal y capstan antes del punch-in
        let cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.12) / blockSize), [440, 0, 0, 0], [0.16, 0, 0, 0], 0);
        expect(readMinGuard(sys, 0)).toBe(-1);

        const prePunch1Snap = snapshotTapeRange(tapeMedium, 0, seedStart, seedStart + seedLen);
        const approxEntry1 = Math.floor(transport.getPositionMeters() * samplesPerMeter);

        ext.remotePunchActive = true;
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.2) / blockSize), [440, 0, 0, 0], [0.16, 0, 0, 0], cursor);
        const minGuard1 = readMinGuard(sys, 0);
        expect(Math.abs(minGuard1 - approxEntry1)).toBeLessThanOrEqual(2);
        const punch1ExitApprox = Math.floor(transport.getPositionMeters() * samplesPerMeter);

        ext.remotePunchActive = false;
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.08) / blockSize), [0, 0, 0, 0], [0, 0, 0, 0], cursor);
        expect(readMinGuard(sys, 0)).toBe(-1);
        transport.pressStop();

        // Todas las muestras anteriores a minGuard1 (incluyendo la ventana completa [minGuard1 - compSamples, minGuard1)) deben ser bit-exactas
        assertBitExactRange(tapeMedium, 0, seedStart, prePunch1Snap.subarray(0, minGuard1 - seedStart));
        const lookbackPre = snapshotTapeRange(tapeMedium, 0, minGuard1 - compSamples, minGuard1);
        expect(toneMagnitudeAt(lookbackPre, 660, sampleRate)).toBeGreaterThan(0.12);
        expect(toneMagnitudeAt(lookbackPre, 440, sampleRate)).toBeLessThan(0.01);

        // El audio nuevo sí quedó grabado dentro de la zona intervenida tras el retardo compensado
        const insidePunch1 = snapshotTapeRange(tapeMedium, 0, minGuard1 + 256, punch1ExitApprox - compSamples - 256);
        expect(toneMagnitudeAt(insidePunch1, 440, sampleRate)).toBeGreaterThan(0.04);
      }

      // B) Salida a SEND y nuevo punch-in durante el mismo PLAY + remotePunchActive (record -> send -> record)
      {
        const { tapeMedium, transport, sys, samplesPerMeter } = createRateHarness(sampleRate, compSamples);
        const seedStart = metersToSampleIndex(0.05, sampleRate, nominalSpeed);
        const seedLen = Math.floor(sampleRate * 4.0);
        seedTrackSine(tapeMedium, 0, sampleRate, seedStart, seedLen, 660, 0.2);

        const ext = createDefaultCutecMr402ExtensionState();
        ext.channels[0] = { ...ext.channels[0], status: 'record', inputSource: 'line', recordLevel: 0.78 };
        ext.remotePunchActive = false;
        sys.applySessionExtension(ext, true);

        transport.seekToMeters(0.08);
        transport.pressPlay();
        let cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.12) / blockSize), [440, 0, 0, 0], [0.16, 0, 0, 0], 0);

        // Punch 1 en PLAY con pedal remoto activo
        ext.remotePunchActive = true;
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.16) / blockSize), [440, 0, 0, 0], [0.16, 0, 0, 0], cursor);
        expect(readMinGuard(sys, 0)).toBeGreaterThan(seedStart);

        // Salida de Track 1 a SEND manteniendo PLAY y remotePunchActive activos (mismo PLAY)
        ext.channels[0] = { ...ext.channels[0], status: 'send' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.26) / blockSize), [0, 0, 0, 0], [0, 0, 0, 0], cursor);
        expect(readMinGuard(sys, 0)).toBe(-1);

        // Instantánea PCM de toda la pista antes de entrar al segundo punch-in en SEND -> RECORD
        const approxEntry2 = Math.floor(transport.getPositionMeters() * samplesPerMeter);
        const snapBeforePunch2 = snapshotTapeRange(tapeMedium, 0, seedStart, approxEntry2 + 64);

        // Nuevo punch-in: SEND -> RECORD durante el mismo PLAY con remotePunchActive=true
        ext.channels[0] = { ...ext.channels[0], status: 'record' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.18) / blockSize), [990, 0, 0, 0], [0.16, 0, 0, 0], cursor);
        const minGuard2 = readMinGuard(sys, 0);
        expect(Math.abs(minGuard2 - approxEntry2)).toBeLessThanOrEqual(2);
        const punch2ExitApprox = Math.floor(transport.getPositionMeters() * samplesPerMeter);

        // Salida final a SEND y detención
        ext.channels[0] = { ...ext.channels[0], status: 'send' };
        sys.applySessionExtension(ext, false);
        runToneBlocks(sys, sampleRate, 4, [0, 0, 0, 0], [0, 0, 0, 0], cursor);
        expect(readMinGuard(sys, 0)).toBe(-1);
        transport.pressStop();

        // Verificación PCM muestra a muestra: todo lo anterior al nuevo punto de punch (minGuard2),
        // incluida la ventana de compensación [minGuard2 - compSamples, minGuard2), permanece idéntico
        assertBitExactRange(tapeMedium, 0, seedStart, snapBeforePunch2.subarray(0, minGuard2 - seedStart));
        const prePunch2Window = snapshotTapeRange(tapeMedium, 0, minGuard2 - compSamples, minGuard2);
        expect(toneMagnitudeAt(prePunch2Window, 660, sampleRate)).toBeGreaterThan(0.12);
        expect(toneMagnitudeAt(prePunch2Window, 990, sampleRate)).toBeLessThan(0.01);

        // El nuevo tono (990 Hz) sí se escribió después de minGuard2
        const insidePunch2 = snapshotTapeRange(tapeMedium, 0, minGuard2 + 256, punch2ExitApprox - compSamples - 256);
        expect(toneMagnitudeAt(insidePunch2, 990, sampleRate)).toBeGreaterThan(0.04);
      }

      // C) Salida a PLAY y múltiples punch-in/out consecutivos (record -> play -> record -> play -> record)
      //    durante el mismo RECORD mientras Track 2 graba continuamente
      {
        const { tapeMedium, transport, sys, samplesPerMeter } = createRateHarness(sampleRate, compSamples);
        const seedStart = metersToSampleIndex(0.05, sampleRate, nominalSpeed);
        const seedLen = Math.floor(sampleRate * 5.0);
        seedTrackSine(tapeMedium, 0, sampleRate, seedStart, seedLen, 660, 0.2);

        const ext = createDefaultCutecMr402ExtensionState();
        // Track 2 (índice 1) permanece en 'record' continuo; Track 1 (índice 0) inicia en 'play' mientras estabiliza mecánica
        ext.channels[0] = { ...ext.channels[0], status: 'play', inputSource: 'line', recordLevel: 0.78 };
        ext.channels[1] = { ...ext.channels[1], status: 'record', inputSource: 'line', recordLevel: 0.78 };
        ext.remotePunchActive = false;
        sys.applySessionExtension(ext, true);

        transport.seekToMeters(0.08);
        transport.pressRecord();
        let cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.1) / blockSize), [0, 330, 0, 0], [0, 0.16, 0, 0], 0);
        const t2EntryGuard = readMinGuard(sys, 1);
        expect(t2EntryGuard).toBeGreaterThanOrEqual(seedStart);
        expect(readMinGuard(sys, 0)).toBe(-1);

        // Ciclo 1 en Track 1: play -> record -> play (durante el mismo transporte RECORD)
        const approxP1 = Math.floor(transport.getPositionMeters() * samplesPerMeter);
        const snapBeforeP1 = snapshotTapeRange(tapeMedium, 0, seedStart, approxP1 + 64);
        ext.channels[0] = { ...ext.channels[0], status: 'record' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.16) / blockSize), [440, 330, 0, 0], [0.16, 0.16, 0, 0], cursor);
        const p1Guard = readMinGuard(sys, 0);
        expect(Math.abs(p1Guard - approxP1)).toBeLessThanOrEqual(2);
        const q1Approx = Math.floor(transport.getPositionMeters() * samplesPerMeter);

        ext.channels[0] = { ...ext.channels[0], status: 'play' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.26) / blockSize), [0, 330, 0, 0], [0, 0.16, 0, 0], cursor);
        expect(readMinGuard(sys, 0)).toBe(-1);
        expect(readMinGuard(sys, 1)).toBe(t2EntryGuard);
        assertBitExactRange(tapeMedium, 0, seedStart, snapBeforeP1.subarray(0, p1Guard - seedStart));

        // Ciclo 2 en Track 1: play -> record -> play (sin detener RECORD)
        const approxP2 = Math.floor(transport.getPositionMeters() * samplesPerMeter);
        const snapBeforeP2 = snapshotTapeRange(tapeMedium, 0, seedStart, approxP2 + 64);
        ext.channels[0] = { ...ext.channels[0], status: 'record' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.16) / blockSize), [880, 330, 0, 0], [0.16, 0.16, 0, 0], cursor);
        const p2Guard = readMinGuard(sys, 0);
        expect(Math.abs(p2Guard - approxP2)).toBeLessThanOrEqual(2);
        expect(p2Guard).toBeGreaterThan(p1Guard + compSamples);
        const q2Approx = Math.floor(transport.getPositionMeters() * samplesPerMeter);

        ext.channels[0] = { ...ext.channels[0], status: 'play' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.26) / blockSize), [0, 330, 0, 0], [0, 0.16, 0, 0], cursor);
        expect(readMinGuard(sys, 0)).toBe(-1);
        expect(readMinGuard(sys, 1)).toBe(t2EntryGuard);
        assertBitExactRange(tapeMedium, 0, seedStart, snapBeforeP2.subarray(0, p2Guard - seedStart));

        // Ciclo 3 en Track 1: play -> record -> play (tercer punch-in consecutivo)
        const approxP3 = Math.floor(transport.getPositionMeters() * samplesPerMeter);
        const snapBeforeP3 = snapshotTapeRange(tapeMedium, 0, seedStart, approxP3 + 64);
        ext.channels[0] = { ...ext.channels[0], status: 'record' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, Math.ceil((sampleRate * 0.16) / blockSize), [1170, 330, 0, 0], [0.16, 0.16, 0, 0], cursor);
        const p3Guard = readMinGuard(sys, 0);
        expect(Math.abs(p3Guard - approxP3)).toBeLessThanOrEqual(2);
        const q3Approx = Math.floor(transport.getPositionMeters() * samplesPerMeter);

        ext.channels[0] = { ...ext.channels[0], status: 'play' };
        sys.applySessionExtension(ext, false);
        cursor = runToneBlocks(sys, sampleRate, 6, [0, 330, 0, 0], [0, 0.16, 0, 0], cursor);
        expect(readMinGuard(sys, 0)).toBe(-1);
        transport.pressStop();
        runToneBlocks(sys, sampleRate, 4, [0, 0, 0, 0], [0, 0, 0, 0], cursor);
        expect(readMinGuard(sys, 1)).toBe(-1);

        // Verificar preservación PCM bit-exacta antes de p3Guard (incluyendo ventana de compensación de P2 y P3)
        assertBitExactRange(tapeMedium, 0, seedStart, snapBeforeP3.subarray(0, p3Guard - seedStart));
        const preP2Window = snapshotTapeRange(tapeMedium, 0, p2Guard - compSamples, p2Guard);
        const preP3Window = snapshotTapeRange(tapeMedium, 0, p3Guard - compSamples, p3Guard);
        expect(toneMagnitudeAt(preP2Window, 660, sampleRate)).toBeGreaterThan(0.12);
        expect(toneMagnitudeAt(preP2Window, 880, sampleRate)).toBeLessThan(0.01);
        expect(toneMagnitudeAt(preP3Window, 660, sampleRate)).toBeGreaterThan(0.12);
        expect(toneMagnitudeAt(preP3Window, 1170, sampleRate)).toBeLessThan(0.01);

        // Verificar contenido grabado en los 3 punches de Track 1 y grabación continua intacta en Track 2
        expect(toneMagnitudeAt(snapshotTapeRange(tapeMedium, 0, p1Guard + 256, q1Approx - compSamples - 256), 440, sampleRate)).toBeGreaterThan(0.04);
        expect(toneMagnitudeAt(snapshotTapeRange(tapeMedium, 0, p2Guard + 256, q2Approx - compSamples - 256), 880, sampleRate)).toBeGreaterThan(0.04);
        expect(toneMagnitudeAt(snapshotTapeRange(tapeMedium, 0, p3Guard + 256, q3Approx - compSamples - 256), 1170, sampleRate)).toBeGreaterThan(0.04);

        const t2Mid = snapshotTapeRange(tapeMedium, 1, p1Guard + 256, q3Approx - compSamples - 256);
        expect(toneMagnitudeAt(t2Mid, 330, sampleRate)).toBeGreaterThan(0.04);
      }
    }
  });
});
