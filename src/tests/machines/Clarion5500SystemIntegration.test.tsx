// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { getDefaultParamsForProcessor } from '../../dsp/effects/UniversalProcessorCatalog';
import {
  CLARION_5500_EQUALIZER_HARDWARE_CONFIG,
  Clarion7BandGraphicEq,
  EqClarion5500,
} from '../../dsp/equalizers/EqClarion5500';
import {
  CLARION_5500_PREAMP_HARDWARE_CONFIG,
  PreampClarion5500,
} from '../../dsp/preamps/PreampClarion5500';
import { createIdleTelemetrySnapshot, Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
} from '../../machines/HardwareModuleCatalog';
import {
  formatChronologicalMachineMenuLabel,
  listRegisteredMachines,
  resolveMachineHardwareConfig,
} from '../../machines/MachineRegistry';
import { CLARION_5500_CONFIG } from '../../machines/clarion5500/Clarion5500Config';
import { Clarion5500System } from '../../machines/clarion5500/Clarion5500System';
import type {
  Clarion5500SystemSessionExtension,
  Xa5500RhythmPreset,
} from '../../machines/clarion5500/Clarion5500Types';
import { ClarionXa5500EchoUnit } from '../../machines/clarion5500/ClarionXa5500EchoUnit';
import { ClarionXa5500MixerUnit } from '../../machines/clarion5500/ClarionXa5500MixerUnit';
import {
  ClarionXa5500RhythmUnit,
  XA5500_FIXED_RHYTHM_PRESETS,
} from '../../machines/clarion5500/ClarionXa5500RhythmUnit';
import {
  ClarionXa5500StereoDeck,
  getFormulationAndEqForTapeSelector,
} from '../../machines/clarion5500/ClarionXa5500StereoDeck';
import { ClarionXd5500RecorderUnit } from '../../machines/clarion5500/ClarionXd5500RecorderUnit';
import { MixerChannel } from '../../mixer/Channel';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createDefaultClarion5500SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { ClarionRackView } from '../../ui/clarion5500/ClarionRackView';

afterEach(() => {
  cleanup();
});

function measureRms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / n);
}

describe('Integración Completa Clarion XD-5500 + XA-5500 (1983) en C.A.S.E.', () => {
  it('1. Registra clarion-5500 en orden cronológico (1983) y expone PRE/EQ intercambiables en C.A.S.E.', () => {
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
    const clarionMeta = machines.find((m) => m.machineId === 'clarion-5500')!;
    const clarionHw = resolveMachineHardwareConfig('clarion-5500').hardwareConfig;
    expect(clarionMeta.releaseYear).toBe(1983);
    expect(clarionHw.identity.shortName).toBe('CLARION XD/XA-5500');
    expect(formatChronologicalMachineMenuLabel(clarionMeta)).toBe('CLARION XD/XA-5500 (1983)');

    const preamps = listPreampHardwareModules();
    const eqs = listEqualizerHardwareModules();
    expect(preamps.some((p) => p.modelId === 'clarion-5500')).toBe(true);
    expect(eqs.some((e) => e.modelId === 'clarion-5500' && e.topology === 'two-band-bass-treble')).toBe(
      true
    );

    const pre = new PreampClarion5500(PROJECT_SAMPLE_RATE, CLARION_5500_PREAMP_HARDWARE_CONFIG);
    pre.setTrimDb(18, true);
    expect(pre.getTrimDb()).toBe(18);
    expect(Number.isFinite(pre.processSample(0.05))).toBe(true);

    const eq = new EqClarion5500(PROJECT_SAMPLE_RATE, CLARION_5500_EQUALIZER_HARDWARE_CONFIG);
    expect(eq.topology).toBe('two-band-bass-treble');

    const ch = new MixerChannel(PROJECT_SAMPLE_RATE, {
      id: 1,
      preampModelId: 'clarion-5500',
      eqModelId: 'clarion-5500',
      inputSelect: 'mic-line',
      trimDb: 10,
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 8,
      eqMidHighFreqHz: 10000,
      eqMidHighGainDb: -6,
      auxMode: 'off',
      auxGain: 0,
      auxPan: 0,
      fader: 0.75,
      pan: 0,
      busLAssign: 'off',
      busRAssign: 'off',
      tapeCueGain: 0,
      tapeCuePan: 0,
    });
    expect(ch.preamp.topology).toBe('clarion-5500-low-normal');
    expect(ch.eq.topology).toBe('two-band-bass-treble');
    expect(Number.isFinite(ch.processSample(0.05).postEqFaderSample)).toBe(true);
  });

  it('2. XD-5500: 3¾ ips, Pitch ±10%, arquitectura de 2 cabezales (sin simul-sync), Low Gain -18dB, Dolby B, FF/REW audible y Memory Stop', () => {
    const xd = new ClarionXd5500RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const base = createDefaultClarion5500SystemSessionExtension().xd5500;

    // 2.1 Pitch ±10%
    xd.applySessionState({ ...base, pitchFraction: 0.25 }); // clamped to +0.10
    expect(xd.transport.getSnapshot().pitchFraction).toBeCloseTo(0.1, 6);
    xd.applySessionState({ ...base, pitchFraction: -0.25 }); // clamped to -0.10
    expect(xd.transport.getSnapshot().pitchFraction).toBeCloseTo(-0.1, 6);

    // 2.2 Pre-grabar un tono de 600 Hz en pista 0 con Dolby B ON
    const recState = structuredClone(base);
    recState.channels[0].mode = 'rec';
    recState.channels[0].gainMode = 'normal';
    recState.channels[0].inputOutputLevel = 0.75;
    recState.dolbyBEnabled = true;
    recState.pitchFraction = 0;
    xd.applySessionState(recState);
    xd.transport.pressRecord();

    // Avanzar rampa y grabar 0.35 s
    const totalRecSamples = Math.floor(PROJECT_SAMPLE_RATE * 0.35);
    const omega600 = (2 * Math.PI * 600) / PROJECT_SAMPLE_RATE;
    for (let i = 0; i < totalRecSamples; i++) {
      xd.processSample(0.12 * Math.sin(omega600 * i), 0, 0, 0, 0, 0, 0, 0, true);
    }
    xd.transport.pressStop();

    // 2.3 Arquitectura de 2 cabezales: si pista 0 vuelve a estar en `'rec'` durante RECORD con entrada en 0,
    // no reproduce el tono de 600 Hz pregrabado simultáneamente (borra y monitorea entrada = ~0)
    xd.transport.seekToMeters(0.01);
    xd.transport.pressRecord();
    let recMonitorSumSq = 0;
    const rampSamples = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
    for (let i = 0; i < rampSamples; i++) {
      const out = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      if (i > Math.floor(PROJECT_SAMPLE_RATE * 0.08)) {
        recMonitorSumSq += out.trackOuts[0] * out.trackOuts[0];
      }
    }
    expect(Math.sqrt(recMonitorSumSq / Math.floor(PROJECT_SAMPLE_RATE * 0.04))).toBeLessThan(0.001);
    xd.transport.pressStop();

    // Re-grabar pista 0 para pruebas de reproducción, Dolby mismatch, Low Gain y FF audible
    xd.transport.seekToMeters(0);
    xd.applySessionState(recState);
    xd.transport.pressRecord();
    for (let i = 0; i < totalRecSamples; i++) {
      xd.processSample(0.12 * Math.sin(omega600 * i), 0, 0, 0, 0, 0, 0, 0, true);
    }
    xd.transport.pressStop();

    // 2.4 Reproducción con Dolby B ON vs OFF (desajuste HF en cinta con Dolby B) + Send bus
    const pbState = structuredClone(base);
    pbState.channels[0].mode = 'play';
    pbState.channels[0].inputOutputLevel = 0.75;
    pbState.mixDownEnabled = true;
    pbState.dolbyBEnabled = true;
    xd.applySessionState(pbState);
    xd.transport.seekToMeters(0.005);
    xd.transport.pressPlay();

    const pbSamples = Math.floor(PROJECT_SAMPLE_RATE * 0.15);
    const pbOn = new Float32Array(pbSamples);
    for (let i = 0; i < pbSamples; i++) {
      pbOn[i] = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true).trackOuts[0];
    }
    const rmsPbOn = measureRms(pbOn, Math.floor(PROJECT_SAMPLE_RATE * 0.09));
    expect(rmsPbOn).toBeGreaterThan(0.02);

    // Cambiar canal 0 a 'send' -> alimenta sendBusOut
    const sendState = structuredClone(pbState);
    sendState.channels[0].mode = 'send';
    xd.applySessionState(sendState);
    let sendSumSq = 0;
    for (let i = 0; i < 2048; i++) {
      const s = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      sendSumSq += s.sendBusOut * s.sendBusOut;
    }
    expect(Math.sqrt(sendSumSq / 2048)).toBeGreaterThan(0.02);

    // 2.5 Señal audible durante FF / REW
    xd.applySessionState(pbState);
    xd.transport.seekToMeters(0.003);
    xd.transport.pressFastForward();
    let ffSumSq = 0;
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.08); i++) {
      const s = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      ffSumSq += s.trackOuts[0] * s.trackOuts[0];
    }
    expect(Math.sqrt(ffSumSq / Math.floor(PROJECT_SAMPLE_RATE * 0.08))).toBeGreaterThan(0.001);
    xd.transport.pressStop();

    // 2.6 Low Gain (-18 dB) reduce drásticamente entrada de ¼" frente a Normal Gain
    const lowState = structuredClone(base);
    lowState.channels[1].mode = 'rec';
    lowState.channels[1].gainMode = 'normal';
    lowState.lineModeEnabled = false;
    xd.applySessionState(lowState);
    const normSample = Math.abs(xd.processSample(0, 0.1, 0, 0, 0, 0, 0, 0, false).trackOuts[1]);
    lowState.channels[1].gainMode = 'low';
    xd.applySessionState(lowState);
    const lowSample = Math.abs(xd.processSample(0, 0.1, 0, 0, 0, 0, 0, 0, false).trackOuts[1]);
    const diffDb = 20 * Math.log10(Math.max(1e-9, lowSample) / Math.max(1e-9, normSample));
    expect(diffDb).toBeCloseTo(CLARION_5500_CONFIG.xd5500.lowGainAttenuationDb.value, 1);

    // 2.7 Memory Stop: se detiene automáticamente al cruzar zeroReferenceMeters durante REW
    const memState = structuredClone(base);
    memState.memoryStopEnabled = true;
    xd.applySessionState(memState);
    xd.transport.seekToMeters(0.2);
    xd.transport.resetZeroCounter(); // zeroRef = 0.2
    xd.transport.seekToMeters(0.6);
    // Sincronizar prevPositionMeters con un step antes de REW
    xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
    xd.transport.pressRewind();
    for (let i = 0; i < PROJECT_SAMPLE_RATE; i++) {
      xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      if (xd.transport.getState() === 'STOP') break;
    }
    expect(xd.transport.getState()).toBe('STOP');
    expect(xd.transport.getPositionMeters()).toBeLessThanOrEqual(0.21);
  }, 20000);

  it('3. XA-5500 Stereo Deck: 1⅞/3¾ ips, ±15% pitch, 120µs/70µs, filtro MPX 19 kHz, Record Mute con ruido físico y APC 12 posiciones', () => {
    const deck = new ClarionXa5500StereoDeck({ sampleRate: PROJECT_SAMPLE_RATE });
    const defDeck = createDefaultClarion5500SystemSessionExtension().xa5500.stereoDeck;

    // 3.1 Mapeo de formulaciones y ecualización 120 µs vs 70 µs
    expect(getFormulationAndEqForTapeSelector('normal').deckEqMicroseconds).toBe(120);
    expect(getFormulationAndEqForTapeSelector('fecr').deckEqMicroseconds).toBe(70);
    expect(getFormulationAndEqForTapeSelector('cro2').deckEqMicroseconds).toBe(70);
    expect(getFormulationAndEqForTapeSelector('metal').deckEqMicroseconds).toBe(70);

    // 3.2 Velocidad dual 1⅞ vs 3¾ ips y Pitch ±15%
    deck.applyState({ ...defDeck, tapeSpeedIps: 1.875, pitchFraction: 0.22 });
    expect(deck.transport.getSnapshot().pitchFraction).toBeCloseTo(0.15, 6);
    deck.applyState({ ...defDeck, tapeSpeedIps: 3.75, pitchFraction: -0.15 });
    expect(deck.transport.getSnapshot().pitchFraction).toBeCloseTo(-0.15, 6);
    deck.transport.pressPlay();
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.12); i++) {
      deck.processSample(0, 0, true);
    }
    expect(Math.abs(deck.transport.getSnapshot().linearVelocityMetersPerSec)).toBeGreaterThan(0.07);
    deck.transport.pressStop();

    // 3.3 Filtro MPX 19 kHz atenúa tono piloto de 19 kHz en monitor de grabación
    const measure19kMonitor = (mpxFilterEnabled: boolean): number => {
      const d = new ClarionXa5500StereoDeck({ sampleRate: PROJECT_SAMPLE_RATE });
      d.applyState({ ...defDeck, mpxFilterEnabled, recordMuteActive: false, recLevel: 0.75 });
      d.transport.pressRecordReady();
      const settle = 1024;
      const len = 2048;
      let sumSq = 0;
      const omega19k = (2 * Math.PI * 19000) / PROJECT_SAMPLE_RATE;
      for (let i = 0; i < settle + len; i++) {
        const s = 0.1 * Math.sin(omega19k * i);
        const o = d.processSample(s, s, true);
        if (i >= settle) sumSq += o.outL * o.outL;
      }
      return Math.sqrt(sumSq / len);
    };
    const rMpxOff = measure19kMonitor(false);
    const rMpxOn = measure19kMonitor(true);
    expect(rMpxOn).toBeLessThan(rMpxOff * 0.2);

    // 3.4 Record Mute físico: borra programa previo y escribe ruido de circuito no-nulo (nunca ceros digitales exactos)
    deck.applyState({ ...defDeck, tapeSpeedIps: 1.875, pitchFraction: 0, recordMuteActive: false });
    deck.transport.seekToMeters(0);
    deck.transport.pressRecord();
    const omega1k = (2 * Math.PI * 1000) / PROJECT_SAMPLE_RATE;
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.25); i++) {
      deck.processSample(0.15 * Math.sin(omega1k * i), 0.15 * Math.sin(omega1k * i), true);
    }
    deck.transport.pressStop();

    // Sobrescribir tramo central con Record Mute ON
    deck.applyState({ ...defDeck, tapeSpeedIps: 1.875, pitchFraction: 0, recordMuteActive: true });
    deck.transport.seekToMeters(0.002);
    deck.transport.pressRecord();
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.2); i++) {
      deck.processSample(0.15 * Math.sin(omega1k * i), 0.15 * Math.sin(omega1k * i), true);
    }
    deck.transport.pressStop();

    // Leer muestras crudas en el tramo borrado con Record Mute
    const mutedSlice = new Float32Array(2048);
    const baseSample = Math.floor(0.005 * (PROJECT_SAMPLE_RATE / 0.047625));
    for (let i = 0; i < mutedSlice.length; i++) {
      mutedSlice[i] = deck.tape.readSample(0, baseSample + i);
    }
    const muteRms = measureRms(mutedSlice);
    expect(muteRms).toBeGreaterThan(1e-6); // Ruido de circuito real
    expect(muteRms).toBeLessThan(0.005); // Muy por debajo de la señal grabada

    // 3.5 APC (Auto Program Control): detecta múltiples canciones separadas por >= 2.4 s y navega con FF + Play
    const apcDeck = new ClarionXa5500StereoDeck({ sampleRate: PROJECT_SAMPLE_RATE });
    const samplesPerSec = PROJECT_SAMPLE_RATE; // 1⅞ ips = 0.047625 m/s -> tapepos exacto
    // Canción 1: 0.2s .. 1.0s
    for (let s = Math.floor(0.2 * samplesPerSec); s < Math.floor(1.0 * samplesPerSec); s++) {
      const val = 0.08 * Math.sin(omega1k * s);
      apcDeck.tape.writeSample(0, s, val);
      apcDeck.tape.writeSample(1, s, val);
    }
    // Pausa de 3.0 s (1.0s .. 4.0s), Canción 2: 4.0s .. 5.0s
    for (let s = Math.floor(4.0 * samplesPerSec); s < Math.floor(5.0 * samplesPerSec); s++) {
      const val = 0.08 * Math.sin(omega1k * s);
      apcDeck.tape.writeSample(0, s, val);
      apcDeck.tape.writeSample(1, s, val);
    }
    const starts = apcDeck.scanProgramStartPositionsMeters();
    expect(starts.length).toBe(2);
    const res = apcDeck.triggerApcSearch(2);
    expect(res.found).toBe(true);
    expect(res.targetMeters).toBeCloseTo(starts[1], 3);
    expect(apcDeck.isApcSearching()).toBe(true);

    for (let i = 0; i < PROJECT_SAMPLE_RATE * 2; i++) {
      apcDeck.processSample(0, 0, true);
      if (!apcDeck.isApcSearching()) break;
    }
    expect(apcDeck.isApcSearching()).toBe(false);
    expect(apcDeck.transport.getState()).toBe('PLAY');
    expect(apcDeck.transport.getPositionMeters()).toBeCloseTo(starts[1], 2);
  }, 20000);

  it('4. XA-5500 Mixer, Graphic EQ 7 bandas (±10 dB), Echo 1/2, 8 ritmos fijos y XS-5500 aislado de Line Out / Mixdown', () => {
    // 4.1 Graphic EQ 7 bandas (±10 dB)
    const geq = new Clarion7BandGraphicEq(PROJECT_SAMPLE_RATE);
    expect(geq.frequenciesHz).toEqual([63, 160, 400, 1000, 2500, 6300, 16000]);
    expect(geq.maxGainDb).toBe(10);
    geq.setBandGainDb(3, 15, true); // 1 kHz clamped to +10 dB
    expect(geq.getBandGainsDb()[3]).toBe(10);

    const measure1kGeq = (gainDb: number) => {
      const g = new Clarion7BandGraphicEq(PROJECT_SAMPLE_RATE);
      g.setBandGainDb(3, gainDb, true);
      let sumIn = 0;
      let sumOut = 0;
      const settle = 2048;
      const n = 2048;
      for (let i = 0; i < settle + n; i++) {
        const x = 0.05 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
        const [yL] = g.processStereoSample(x, x);
        if (i >= settle) {
          sumIn += x * x;
          sumOut += yL * yL;
        }
      }
      return 20 * Math.log10(Math.sqrt(sumOut / n) / Math.sqrt(sumIn / n));
    };
    expect(measure1kGeq(10)).toBeGreaterThan(8.5);
    expect(measure1kGeq(-10)).toBeLessThan(-8.5);

    // 4.2 Unidad de Eco analógico: Off / Echo 1 (variable) / Echo 2 (slapback fijo)
    const echo = new ClarionXa5500EchoUnit(PROJECT_SAMPLE_RATE);
    echo.applyState({ mode: 'off', delayMs: 120, repeat: 0.5, level: 0.8 }, true);
    expect(echo.processSample(0.2)).toBe(0);

    echo.applyState({ mode: 'echo-1', delayMs: 50, repeat: 0.5, level: 0.8 }, true);
    let echoWetPeak = 0;
    const totalEchoSamp = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
    for (let i = 0; i < totalEchoSamp; i++) {
      const y = Math.abs(echo.processSample(i === 0 ? 0.5 : 0));
      if (i > Math.floor(PROJECT_SAMPLE_RATE * 0.03) && y > echoWetPeak) {
        echoWetPeak = y;
      }
    }
    expect(echoWetPeak).toBeGreaterThan(0.05);

    echo.reset();
    echo.applyState({ mode: 'echo-2', delayMs: 300, repeat: 0.88, level: 0.8 }, true);
    expect(echo.getMode()).toBe('echo-2');
    let echo2Peak = 0;
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.16); i++) {
      const y = Math.abs(echo.processSample(i === 0 ? 0.5 : 0));
      if (i > Math.floor(PROJECT_SAMPLE_RATE * 0.09) && y > echo2Peak) {
        echo2Peak = y;
      }
    }
    expect(echo2Peak).toBeGreaterThan(0.05);

    // 4.3 Unidad de Ritmos XA-5500 (1983): exactamente 8 presets fijos + downbeat bar LED + switches
    const presetKeys = Object.keys(XA5500_FIXED_RHYTHM_PRESETS) as Xa5500RhythmPreset[];
    expect(presetKeys).toHaveLength(8);
    expect(presetKeys).toEqual([
      'beguine',
      'bossa-nova',
      'bossa-rock',
      'rock',
      'swing',
      'march',
      'waltz-rock',
      'waltz',
    ]);

    const rhythm = new ClarionXa5500RhythmUnit(PROJECT_SAMPLE_RATE);
    for (const preset of presetKeys) {
      rhythm.reset();
      rhythm.applyState({
        preset,
        running: true,
        tempoBpm: 120,
        level: 0.75,
        instrumentSwitches: {
          kick: true,
          snare: true,
          hihat: true,
          cymbal: true,
          percussion: true,
        },
      });
      let peak = 0;
      for (let i = 0; i < 4096; i++) {
        const y = Math.abs(rhythm.processSample());
        if (i === 5) expect(rhythm.isDownbeatBarLedLit()).toBe(true);
        if (y > peak) peak = y;
      }
      expect(peak).toBeGreaterThan(0.01);
    }

    // 4.4 XS-5500 3-way speaker simulation solo colorea speakerOut cuando está activo, nunca masterOut / Line Out
    const sys = new Clarion5500System({ sampleRate: PROJECT_SAMPLE_RATE });
    const ext = createDefaultClarion5500SystemSessionExtension();
    ext.xa5500.channels[0].inputSource = 'mic-line';
    ext.xa5500.channels[0].fader = 0.75;
    ext.xa5500.channels[0].monitorLevel = 0;
    ext.xa5500.masterLevel = 0.75;
    ext.xa5500.speakerMonitorEnabled = true;
    ext.xa5500.xs5500SpeakersEnabled = true;
    sys.applyLiveSessionExtension(ext, true);

    const bs = 256;
    const subBass = new Float32Array(bs);
    let ph = 0;
    const w35 = (2 * Math.PI * 35) / PROJECT_SAMPLE_RATE; // 35 Hz debajo del corte 78 Hz de XS-5500
    let lastOut = sys.processBlock({ extLineIn: [null, null, null, null] }, bs);
    for (let b = 0; b < 30; b++) {
      for (let i = 0; i < bs; i++) {
        subBass[i] = 0.12 * Math.sin(ph);
        ph += w35;
      }
      lastOut = sys.processBlock({ extLineIn: [subBass, null, null, null] }, bs);
    }
    const lineRms = measureRms(lastOut.stereoOutL);
    const xsSpeakerRms = measureRms(lastOut.speakerOutL);
    expect(lineRms).toBeGreaterThan(0.025);
    expect(xsSpeakerRms).toBeLessThan(lineRms * 0.45); // 78 Hz HPF de XS-5500 atenúa subgraves en altavoz sin tocar Line Out

    // Desactivar XS-5500 -> speakerOut vuelve a plano igual que masterOut
    ext.xa5500.xs5500SpeakersEnabled = false;
    sys.applyLiveSessionExtension(ext, true);
    for (let b = 0; b < 25; b++) {
      for (let i = 0; i < bs; i++) {
        subBass[i] = 0.12 * Math.sin(ph);
        ph += w35;
      }
      lastOut = sys.processBlock({ extLineIn: [subBass, null, null, null] }, bs);
    }
    expect(measureRms(lastOut.speakerOutL)).toBeCloseTo(measureRms(lastOut.stereoOutL), 2);
  }, 20000);

  it('5. Intercambio PRE/EQ en XA-5500, inserts POST-PRE/POST-EQ, FX A/B, Master M1-M3, flujo de grabación AudioEngine, phones sin doble atenuación y persistencia dual-cassette', async () => {
    // 5.1 Intercambio de PRE/EQ en ClarionXa5500MixerUnit
    const measure400Hz = (eqModelId: 'clarion-5500' | 'tascam-244', eqLowGain: number) => {
      const mixer = new ClarionXa5500MixerUnit(PROJECT_SAMPLE_RATE);
      const st = createDefaultClarion5500SystemSessionExtension().xa5500;
      st.masterLevel = 0.75;
      st.channels[0] = {
        ...st.channels[0],
        inputSource: 'mic-line',
        inputTrimDb: 0,
        fader: 0.75,
        eqModelId,
        eqLowMidFreqHz: eqModelId === 'tascam-244' ? 400 : 100,
        bassDb: eqLowGain,
        trebleDb: 0,
      };
      mixer.applyState(st, true);
      const settle = Math.floor(PROJECT_SAMPLE_RATE * 0.1);
      const n = 2048;
      let sumSq = 0;
      for (let i = 0; i < settle + n; i++) {
        const x = 0.05 * Math.sin((2 * Math.PI * 400 * i) / PROJECT_SAMPLE_RATE);
        const o = mixer.processSample({
          xdTrackOuts: [0, 0, 0, 0],
          extLineIn: [x, 0, 0, 0],
          xdSendBusIn: 0,
          xdMixOutL: 0,
          xdMixOutR: 0,
          stereoDeckPbL: 0,
          stereoDeckPbR: 0,
          monitorFromStereoDeck: false,
        });
        if (i >= settle) sumSq += o.masterOutL * o.masterOutL;
      }
      return Math.sqrt(sumSq / n);
    };
    const rmsClarion = measure400Hz('clarion-5500', 0);
    const rms244Boost = measure400Hz('tascam-244', 12);
    expect(rms244Boost).toBeGreaterThan(rmsClarion * 2.5);

    // 5.2 WorkletProcessorCore en modo 'clarion-5500': inserciones, FX A/B y Master M1
    const runCore = (mutate?: (g: ReturnType<typeof createDefaultUniversalRoutingConfig>) => void) => {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'clarion-5500');
      const ext = createDefaultClarion5500SystemSessionExtension();
      ext.xa5500.channels[0].inputSource = 'mic-line';
      ext.xa5500.channels[0].fader = 0.75;
      ext.xa5500.masterLevel = 0.75;
      core.handleMessage({ type: 'clarion5500Extension', extension: ext });

      const graph = createDefaultUniversalRoutingConfig();
      if (mutate) mutate(graph);
      core.handleMessage({ type: 'universalRouting', config: graph, immediate: true });

      const bs = 128;
      const numBlocks = 30;
      const inBuf = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      const capL = new Float32Array(bs * numBlocks);
      let ph = 0;
      const w = (2 * Math.PI * 1000) / PROJECT_SAMPLE_RATE;
      for (let b = 0; b < numBlocks; b++) {
        for (let i = 0; i < bs; i++) {
          inBuf[i] = 0.06 * Math.sin(ph);
          ph += w;
        }
        core.process([inBuf, undefined, undefined, undefined], outL, outR, bs);
        capL.set(outL, b * bs);
      }
      return measureRms(capL, bs * 10);
    };

    const dry = runCore();
    const withPostPre = runCore((g) => {
      const s = g.processorSlots.find((x) => x.id === 'slot-ch1-access');
      if (s) {
        s.processorType = 'ehx-lpb1';
        s.bypassed = false;
        s.params = { ...getDefaultParamsForProcessor('ehx-lpb1'), boost: 0.9 };
      }
    });
    const withMaster = runCore((g) => {
      const m1 = g.processorSlots.find((x) => x.id === 'slot-master-eq');
      if (m1) {
        m1.processorType = 'parametric-bus-eq';
        m1.bypassed = false;
        m1.params = {
          ...getDefaultParamsForProcessor('parametric-bus-eq'),
          lowFreqHz: 500,
          lowGainDb: 12,
          highFreqHz: 1500,
          highGainDb: 12,
          mix: 1,
        };
      }
    });
    expect(dry).toBeGreaterThan(0.02);
    expect(withPostPre).toBeGreaterThan(dry * 1.4);
    expect(withMaster).toBeGreaterThan(dry * 1.3);

    // 5.3 Tascam244DspKernel phones sin doble atenuación (al poner phonesLevel a 0.7 tanto en Clarion como en monitoring, salida no queda doblemente atenuada)
    const clarionHwCfg = resolveMachineHardwareConfig('clarion-5500').hardwareConfig;
    const lenC60 = clarionHwCfg.cassette.defaultFormatSpec.physicalLengthMeters?.['C-60'] ?? 85.725;
    const kernelTape = new SparseTapeMedium(
      lenC60,
      clarionHwCfg.tapeSpeed.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const kernelTransport = new TransportEngine(
      lenC60,
      clarionHwCfg.transport,
      clarionHwCfg.cassette.defaultFormatSpec
    );
    const kernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      kernelTape,
      kernelTransport,
      clarionHwCfg
    );
    const kExt = createDefaultClarion5500SystemSessionExtension();
    kExt.xa5500.channels[0].inputSource = 'mic-line';
    kExt.xa5500.channels[0].fader = 0.75;
    kExt.xa5500.channels[0].monitorLevel = 0;
    kExt.xa5500.masterLevel = 0.75;
    kExt.xa5500.phonesLevel = 0.7;
    kExt.xa5500.speakerMonitorEnabled = false;
    kernel.applyClarion5500Extension(kExt);
    kernel.setPhonesLevel(0.7, true);

    const bs = 128;
    const tone = new Float32Array(bs);
    const outPhonesL = new Float32Array(bs);
    const outPhonesR = new Float32Array(bs);
    const outLineL = new Float32Array(bs);
    const outLineR = new Float32Array(bs);
    for (let b = 0; b < 25; b++) {
      for (let i = 0; i < bs; i++) {
        tone[i] = 0.08 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / PROJECT_SAMPLE_RATE);
      }
      kernel.processBlock({
        inputs: [tone],
        outputs: [outPhonesL, outPhonesR],
        lineOut: [outLineL, outLineR],
        blockSize: bs,
      });
    }
    const lineOutRms = measureRms(outLineL);
    const phonesOutRms = measureRms(outPhonesL);
    expect(lineOutRms).toBeGreaterThan(0.05);
    expect(phonesOutRms / lineOutRms).toBeGreaterThan(0.85);

    // 5.4 AudioEngine flujo completo de armado XD-5500, Record Ready, Punch-In/Out, Mixdown WAV y Persistencia Dual-Cassette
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
      machineId: 'clarion-5500',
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
        workletCore = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, (outbound) => {
          node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
        });
        return node as unknown as AudioWorkletNode;
      },
      workletModuleUrl: '/mock/worklet.js',
    });
    expect(engine.getSecondaryCassetteState()).not.toBeNull();

    // Sin pista en 'rec', pressRecordReady devuelve error claro
    const errNoArm = engine.pressRecordReady();
    expect(errNoArm.ok).toBe(false);
    expect(errNoArm.errorMessage).toBeTruthy();

    // Armar pista 1 en XD-5500 sincroniza session.mixer.channels[0].recArmed automáticamente
    engine.updateClarion5500Extension((prev) => ({
      ...prev,
      xd5500: {
        ...prev.xd5500,
        channels: prev.xd5500.channels.map((ch, idx) =>
          idx === 0 ? { ...ch, mode: 'rec' as const } : ch
        ) as Clarion5500SystemSessionExtension['xd5500']['channels'],
      },
      xa5500: {
        ...prev.xa5500,
        channels: prev.xa5500.channels.map((ch, idx) =>
          idx === 0 ? { ...ch, inputSource: 'mic-line' as const } : ch
        ) as Clarion5500SystemSessionExtension['xa5500']['channels'],
        graphicEqEnabled: true,
        graphicEqBandsDb: [3, 1, 0, 2, 0, -1, 4],
        echo: { mode: 'echo-1', delayMs: 140, repeat: 0.48, level: 0.6 },
        rhythm: {
          ...prev.xa5500.rhythm,
          preset: 'bossa-nova',
          tempoBpm: 118,
        },
        stereoDeck: {
          ...prev.xa5500.stereoDeck,
          tapeSelector: 'metal',
          formulationId: 'tdk-ma',
          mpxFilterEnabled: true,
          apcTargetIndex: 2,
        },
      },
    }));

    expect(engine.getSnapshot().session.mixer.channels[0].recArmed).toBe(true);
    expect(engine.pressRecordReady().ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('RECORD_READY');

    const recStart = await engine.startOrPunchInRecord();
    expect(recStart.ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('RECORD');

    const punchOut = await engine.togglePunchInOut();
    expect(punchOut.ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    engine.stop();

    // Mixdown WAV 24-bit offline
    const mix = engine.renderStereoMixdown('Clarion 5500 Offline Mixdown');
    expect(mix.wavBlob.size).toBeGreaterThan(44);
    expect(mix.externalSupport.sourceMachineId).toBe('clarion-5500');

    // Aislamiento de workspace al cambiar de máquina
    engine.selectMachine('tascam-244');
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('tascam-244');
    expect(engine.getSecondaryCassetteState()).toBeNull();
    engine.selectMachine('clarion-5500');
    expect(engine.getClarion5500Extension().xa5500.rhythm.preset).toBe('bossa-nova');
    expect(engine.getSecondaryCassetteState()).not.toBeNull();

    // Persistencia portable con primary + secondary cassette
    const pkgJson = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle(),
      engine.getSecondaryCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(pkgJson);
    expect(parsed.session.machineId).toBe('clarion-5500');
    expect(parsed.secondaryCassette).toBeDefined();

    const fresh = new AudioEngine();
    fresh.loadFullSession(parsed.session, parsed.cassette, parsed.secondaryCassette);
    const freshExt = fresh.getClarion5500Extension();
    expect(freshExt.xa5500.graphicEqBandsDb).toEqual([3, 1, 0, 2, 0, -1, 4]);
    expect(freshExt.xa5500.echo.mode).toBe('echo-1');
    expect(freshExt.xa5500.rhythm.preset).toBe('bossa-nova');
    expect(freshExt.xa5500.stereoDeck.tapeSelector).toBe('metal');
    expect(freshExt.xa5500.stereoDeck.mpxFilterEnabled).toBe(true);
    expect(fresh.getSecondaryCassetteState()?.id).toBe(
      parsed.secondaryCassette?.state.id
    );

    // Restaurar módulos PRE/EQ de fábrica
    fresh.updateClarion5500Extension((prev) => ({
      ...prev,
      xa5500: {
        ...prev.xa5500,
        channels: prev.xa5500.channels.map((ch, idx) =>
          idx === 0 ? { ...ch, preampModelId: 'tascam-244', eqModelId: 'teac-144' } : ch
        ) as Clarion5500SystemSessionExtension['xa5500']['channels'],
      },
    }));
    fresh.restoreFactoryPreampAndEq();
    const afterRestore = fresh.getClarion5500Extension();
    expect(afterRestore.xa5500.channels[0].preampModelId).toBe('clarion-5500');
    expect(afterRestore.xa5500.channels[0].eqModelId).toBe('clarion-5500');

    engine.dispose();
    fresh.dispose();
  }, 25000);

  it('6. ClarionRackView y <App /> en JSDOM: renderiza el rack XD-5500 + XA-5500, responde a controles clave y gestiona armado/errores de grabación', async () => {
    let ext = createDefaultClarion5500SystemSessionExtension();
    const onUpdateExtension = vi.fn(
      (updater: (prev: Clarion5500SystemSessionExtension) => Clarion5500SystemSessionExtension) => {
        ext = updater(ext);
      }
    );
    const onDispatchStereoDeckCommand = vi.fn();
    const onRecord = vi.fn();
    const onRecordReady = vi.fn();
    const onPunchInOut = vi.fn();
    const onSetPhonesLevel = vi.fn();
    const noop = vi.fn();

    const makeProps = (recordingError: string | null = null) => ({
      extension: ext,
      primaryCassette: createCassetteState({ id: 'cas-p', label: 'Master 4T', lengthCode: 'C-60' }),
      secondaryCassette: createCassetteState({
        id: 'cas-s',
        label: 'Stereo Master',
        lengthCode: 'C-60',
      }),
      transport: {
        state: 'STOP' as const,
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
        pitchFraction: 0,
        zeroReferenceMeters: 0,
      },
      telemetry: createIdleTelemetrySnapshot(4),
      channels: createInitialSessionForMachine({
        id: 'ui-clarion',
        cassetteId: 'cas-p',
        machineId: 'clarion-5500',
      }).mixer.channels,
      audioInputDevices: [],
      availablePhysicalInputs: 4,
      hasTestSynthChannel: false,
      micConnected: false,
      connectedDeviceSummary: null,
      onUpdateExtension,
      onDispatchStereoDeckCommand,
      onInsertNewBlankSecondaryCassette: noop,
      onExportSecondaryCassetteJson: () => null,
      onImportSecondaryCassetteBundle: () => ({ ok: true }),
      onChannelAudioInputChange: noop,
      onDetectAudioDevices: noop,
      onTriggerSynthNote: noop,
      onImportAudioFile: noop,
      onPlay: noop,
      onStop: noop,
      onPause: noop,
      onRecord,
      onRecordReady,
      onPunchInOut,
      recordingError,
      onRewind: noop,
      onFastForward: noop,
      onZeroReturn: noop,
      onResetCounter: noop,
      onSetMemory: noop,
      onClearMemory: noop,
      onSearchMemory: noop,
      onSeekMeters: noop,
      onSetPhonesLevel,
      onOpenCassetteDialog: noop,
    });

    const { rerender } = render(<ClarionRackView {...makeProps('Falta armar pista')} />);
    expect(screen.getByTestId('clarion-5500-rack-view')).toBeTruthy();
    expect(screen.getByTestId('clarion-recording-error').textContent).toContain('Falta armar pista');
    expect(screen.queryByTestId('channel-1-input-led-meter')).toBeNull();
    expect(screen.queryByTestId('channel-2-input-led-meter')).toBeNull();
    expect(screen.queryByTestId('channel-3-input-led-meter')).toBeNull();
    expect(screen.queryByTestId('channel-4-input-led-meter')).toBeNull();
    expect(screen.getByTestId('master-post-fader-led-meter')).toBeTruthy();

    // Reordenamiento vertical del rack
    fireEvent.click(screen.getByTestId('clarion-rack-order-toggle'));
    expect(ext.interconnect.rackOrder).toBe('xa-top');

    // Modo de canal XD-5500 + marcador físico de posición
    fireEvent.click(screen.getByTestId('xd5500-ch-1-mode-rec'));
    expect(ext.xd5500.channels[0].mode).toBe('rec');
    fireEvent.click(screen.getByTestId('xd5500-ch-1-marker-btn'));
    expect(ext.xd5500.channels[0].positionMarker).not.toBeNull();

    // XA-5500: Echo 2, Preset Rhythm 'swing', XS-5500 toggle, Stereo Deck Metal + MPX + Play
    fireEvent.click(screen.getByTestId('xa5500-echo-mode-echo-2'));
    expect(ext.xa5500.echo.mode).toBe('echo-2');
    fireEvent.click(screen.getByTestId('xa5500-rhythm-preset-swing'));
    expect(ext.xa5500.rhythm.preset).toBe('swing');
    fireEvent.click(screen.getByTestId('xa5500-speaker-amp-toggle'));
    expect(ext.xa5500.speakerMonitorEnabled).toBe(true);
    fireEvent.click(screen.getByTestId('xa5500-xs5500-toggle'));
    expect(ext.xa5500.xs5500SpeakersEnabled).toBe(true);
    fireEvent.click(screen.getByTestId('xa5500-deck-tape-metal'));
    expect(ext.xa5500.stereoDeck.tapeSelector).toBe('metal');
    fireEvent.click(screen.getByTestId('xa5500-deck-mpx-toggle'));
    expect(ext.xa5500.stereoDeck.mpxFilterEnabled).toBe(true);
    fireEvent.click(screen.getByTestId('xa5500-deck-play-btn'));
    expect(onDispatchStereoDeckCommand).toHaveBeenCalledWith('play');

    rerender(<ClarionRackView {...makeProps(null)} />);
    expect(screen.queryByTestId('clarion-recording-error')).toBeNull();
    fireEvent.click(screen.getByTestId('xd5500-rec-ready-btn'));
    expect(onRecordReady).toHaveBeenCalledTimes(1);

    cleanup();

    // Montaje completo de <App /> cambiando al Clarion XD-5500 + XA-5500 desde machine-switcher-select
    render(<App />);
    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(switcher, { target: { value: 'clarion-5500' } });
    });

    expect(screen.getByTestId('clarion-5500-rack-view')).toBeTruthy();
    expect(screen.getByTestId('tape-timeline-panel')).toBeTruthy();
    expect(screen.getByTestId('transport-loop-btn')).toBeTruthy();
    expect(screen.getByTestId('timeline-set-in-btn')).toBeTruthy();
    expect(screen.getByTestId('timeline-set-out-btn')).toBeTruthy();
    expect(screen.getByTestId('timeline-playhead')).toBeTruthy();
    expect(screen.getByTestId('timeline-track-1')).toBeTruthy();
    expect(screen.getByTestId('timeline-track-4')).toBeTruthy();

    // Intentar PUNCH/REC READY sin pista armada -> muestra banner visible de error en ClarionRackView
    await act(async () => {
      fireEvent.click(screen.getByTestId('xd5500-rec-ready-btn'));
    });
    expect(screen.getByTestId('clarion-recording-error')).toBeTruthy();

    // Armar TRACK 1 en REC y volver a pulsar REC READY -> limpia el error y entra en RECORD_READY
    await act(async () => {
      fireEvent.click(screen.getByTestId('xd5500-ch-1-mode-rec'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('xd5500-rec-ready-btn'));
    });
    expect(screen.queryByTestId('clarion-recording-error')).toBeNull();
  }, 25000);

  it('7. Dolby B ON/OFF consistente en kernel, importación, demo, bounce 4CH, mixdown offline (con pista en REC) e importación externa', () => {
    const hwCfg = resolveMachineHardwareConfig('clarion-5500').hardwareConfig;
    const lenC60 = hwCfg.cassette.defaultFormatSpec.physicalLengthMeters?.['C-60'] ?? 85.725;
    const kernelTape = new SparseTapeMedium(lenC60, hwCfg.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
    const kernelTransport = new TransportEngine(lenC60, hwCfg.transport, hwCfg.cassette.defaultFormatSpec);
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, kernelTape, kernelTransport, hwCfg);

    expect(kernel.isDolbyBEnabled()).toBe(true);
    const extOff = createDefaultClarion5500SystemSessionExtension();
    extOff.xd5500.dolbyBEnabled = false;
    kernel.applyClarion5500Extension(extOff);
    expect(kernel.isDolbyBEnabled()).toBe(false);

    // Importación y demo con Dolby B ON vs OFF
    const engine = new AudioEngine(undefined, { machineId: 'clarion-5500' });
    engine.resetToDemoCassette();
    expect(engine.getSnapshot().session.tracks[0].recordings[0]?.nrMode).toBe('dolby-b');

    // Cambiar Dolby B a OFF y re-grabar vía importFloat32ToTrack
    engine.updateClarion5500Extension((prev) => ({
      ...prev,
      xd5500: { ...prev.xd5500, dolbyBEnabled: false },
    }));

    const durSec = 0.6;
    const nSamples = Math.floor(PROJECT_SAMPLE_RATE * durSec);
    const tone6k = new Float32Array(nSamples);
    const tone400 = new Float32Array(nSamples);
    for (let i = 0; i < nSamples; i++) {
      tone6k[i] = 0.35 * Math.sin((2 * Math.PI * 6000 * i) / PROJECT_SAMPLE_RATE);
      tone400[i] = 0.35 * Math.sin((2 * Math.PI * 400 * i) / PROJECT_SAMPLE_RATE);
    }

    engine.importFloat32ToTrack(0, tone6k, PROJECT_SAMPLE_RATE, 'Clarion 6kHz Off', {
      replaceFullTrack: true,
      setInputSelectTape: true,
    });
    expect(engine.getSnapshot().session.tracks[0].recordings[0]?.nrMode).toBe('off');
    expect(engine.getClarion5500Extension().xd5500.channels[0].mode).toBe('play');
    expect(engine.getClarion5500Extension().xa5500.channels[0].inputSource).toBe('xd-tape');

    // Reproducir pista grabada sin Dolby con Dolby OFF vs Dolby ON (con Dolby ON debe atenuar HF)
    const measurePlayback6k = (dolbyOn: boolean, trackIdx: 0 | 1): number => {
      const xd = new ClarionXd5500RecorderUnit({
        sampleRate: PROJECT_SAMPLE_RATE,
        tape: engine.getTapeMedium(),
      });
      const st = structuredClone(engine.getClarion5500Extension().xd5500);
      st.dolbyBEnabled = dolbyOn;
      st.channels[trackIdx].mode = 'play';
      st.channels[trackIdx].inputOutputLevel = 0.75;
      xd.applySessionState(st);
      xd.transport.seekToMeters(0.01);
      xd.transport.pressPlay();
      const total = Math.floor(PROJECT_SAMPLE_RATE * 0.35);
      const buf = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        buf[i] = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true).trackOuts[trackIdx];
      }
      return measureRms(buf, Math.floor(PROJECT_SAMPLE_RATE * 0.12));
    };

    const offRecordedDecodedOff = measurePlayback6k(false, 0);
    const offRecordedDecodedOn = measurePlayback6k(true, 0);
    expect(offRecordedDecodedOff).toBeGreaterThan(offRecordedDecodedOn * 1.35);

    // Importar en pista 1 con Dolby B ON
    engine.updateClarion5500Extension((prev) => ({
      ...prev,
      xd5500: { ...prev.xd5500, dolbyBEnabled: true },
    }));
    engine.importFloat32ToTrack(1, tone6k, PROJECT_SAMPLE_RATE, 'Clarion 6kHz Dolby B', {
      replaceFullTrack: true,
      setInputSelectTape: true,
    });
    expect(engine.getSnapshot().session.tracks[1].recordings[0]?.nrMode).toBe('dolby-b');

    const onRecordedDecodedOn = measurePlayback6k(true, 1);
    const onRecordedDecodedOff = measurePlayback6k(false, 1);
    // Cinta Dolby B sin decodificar tiene realce HF respecto a decodificada correctamente; decodificada coincide con pista sin Dolby
    expect(onRecordedDecodedOff).toBeGreaterThan(onRecordedDecodedOn * 1.25);
    expect(onRecordedDecodedOn / offRecordedDecodedOff).toBeGreaterThan(0.75);
    expect(onRecordedDecodedOn / offRecordedDecodedOff).toBeLessThan(1.3);

    // Bounce en modo por defecto ('four-channel'): Pista 0 (pan L) + Pista 1 (pan R) -> Pista 2 (bus L)
    // Limpiar pistas 2 y 3 primero y colocar tono 400 Hz en Pista 0 y 6 kHz en Pista 1
    engine.importFloat32ToTrack(0, tone400, PROJECT_SAMPLE_RATE, 'Bounce Src L', {
      replaceFullTrack: true,
      setInputSelectTape: true,
    });
    engine.getTapeMedium().eraseRange(2, 0, engine.getTapeMedium().totalSamplesPerTrack, 0);
    engine.getTapeMedium().eraseRange(3, 0, engine.getTapeMedium().totalSamplesPerTrack, 0);
    engine.getSnapshot().session.tracks[2].recordings = [];
    engine.getSnapshot().session.tracks[3].recordings = [];

    engine.updateClarion5500Extension((prev) => ({
      ...prev,
      xd5500: { ...prev.xd5500, dolbyBEnabled: true },
      xa5500: {
        ...prev.xa5500,
        masterLevel: 0.75,
        graphicEqEnabled: false,
        echo: { ...prev.xa5500.echo, mode: 'off' },
        rhythm: { ...prev.xa5500.rhythm, running: false },
        channels: prev.xa5500.channels.map((ch, idx) => ({
          ...ch,
          inputSource: idx < 2 ? ('xd-tape' as const) : ('off' as const),
          pan: idx === 0 ? -1 : idx === 1 ? 1 : 0,
          fader: 0.75,
        })) as Clarion5500SystemSessionExtension['xa5500']['channels'],
      },
    }));

    const bounceRes = engine.bounceTracks([0, 1], 2);
    expect(bounceRes.ok).toBe(true);
    expect(engine.getSnapshot().session.tracks[2].recordings[0]?.nrMode).toBe('dolby-b');

    // Mixdown offline con Pista 0 armada en 'rec' y punchInArmed=true NO debe silenciar ni borrar cinta
    engine.updateClarion5500Extension((prev) => ({
      ...prev,
      xd5500: {
        ...prev.xd5500,
        punchInArmed: true,
        channels: prev.xd5500.channels.map((ch, idx) =>
          idx === 0 ? { ...ch, mode: 'rec' as const } : ch
        ) as Clarion5500SystemSessionExtension['xd5500']['channels'],
      },
    }));
    const mix = engine.renderStereoMixdown('Clarion Mixdown Test');
    expect(measureRms(mix.externalSupport.leftChannel, Math.floor(PROJECT_SAMPLE_RATE * 0.1))).toBeGreaterThan(
      0.02
    );

    // Importación externa en pista 3+4 registra nrMode coherente con xd5500.dolbyBEnabled
    engine.updateClarion5500Extension((prev) => ({
      ...prev,
      xd5500: { ...prev.xd5500, dolbyBEnabled: false },
    }));
    engine.importExternalMixdownToTrackPair(mix.externalSupport, '3-4');
    expect(engine.getSnapshot().session.tracks[2].recordings[0]?.nrMode).toBe('off');
    expect(engine.getSnapshot().session.tracks[3].recordings[0]?.nrMode).toBe('off');

    // Re-seed demo tras apagar Dolby B -> regions quedan con nrMode 'off'
    engine.resetToDemoCassette();
    expect(engine.getSnapshot().session.tracks[0].recordings[0]?.nrMode).toBe('dolby-b');
    engine.updateClarion5500Extension((prev) => ({
      ...prev,
      xd5500: { ...prev.xd5500, dolbyBEnabled: false },
    }));
    for (let t = 0; t < 4; t++) {
      engine.getSnapshot().session.tracks[t].recordings = [];
    }
    (engine as unknown as { seedDemoCassetteContent: () => void }).seedDemoCassetteContent();
    expect(engine.getSnapshot().session.tracks[0].recordings[0]?.nrMode).toBe('off');
    engine.dispose();
  }, 25000);

  it('8. TapeDefect[], coercivityRetention y envejecimiento en XD-5500 y XA-5500 Stereo Deck sin alterar 120µs/70µs del deck maestro', () => {
    // 8.1 XD-5500: TapeDefect (dropout en pista 1 únicamente) + setTapeAgingRetentionFactor
    const xd = new ClarionXd5500RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const xdBase = createDefaultClarion5500SystemSessionExtension().xd5500;
    const recXd = structuredClone(xdBase);
    recXd.channels[0].mode = 'rec';
    recXd.channels[1].mode = 'rec';
    recXd.dolbyBEnabled = false;
    xd.applySessionState(recXd);
    xd.transport.pressRecord();
    const omega1k = (2 * Math.PI * 1000) / PROJECT_SAMPLE_RATE;
    const totalSamples = Math.floor(PROJECT_SAMPLE_RATE * 1.4); // ~0.133 m a 3¾ ips
    for (let i = 0; i < totalSamples; i++) {
      const s = 0.09 * Math.sin(omega1k * i);
      xd.processSample(s, s, 0, 0, 0, 0, 0, 0, true);
    }
    xd.transport.pressStop();

    const pbXd = structuredClone(xdBase);
    pbXd.channels[0].mode = 'play';
    pbXd.channels[1].mode = 'play';
    pbXd.dolbyBEnabled = false;
    xd.applySessionState(pbXd);
    xd.setTapeProfile('tdk-sa', 0.5, 1.0, [
      {
        id: 'def-xd-drop',
        type: 'severe-loss',
        position: 0.055,
        length: 0.025,
        severity: 0.95,
        affectedTracks: [1],
      },
    ]);

    xd.transport.seekToMeters(0.025);
    xd.transport.pressPlay();
    const outT1Before: number[] = [];
    const outT1Defect: number[] = [];
    const outT2Defect: number[] = [];
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.75); i++) {
      const pos = xd.transport.getPositionMeters();
      const step = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      if (pos >= 0.032 && pos <= 0.048) {
        outT1Before.push(step.trackOuts[0]);
      } else if (pos >= 0.06 && pos <= 0.075) {
        outT1Defect.push(step.trackOuts[0]);
        outT2Defect.push(step.trackOuts[1]);
      }
    }
    xd.transport.pressStop();

    const rmsBefore = measureRms(new Float32Array(outT1Before));
    const rmsDefectT1 = measureRms(new Float32Array(outT1Defect));
    const rmsDefectT2 = measureRms(new Float32Array(outT2Defect));
    expect(rmsBefore).toBeGreaterThan(0.03);
    expect(rmsDefectT1).toBeLessThan(rmsBefore * 0.35);
    expect(rmsDefectT2).toBeGreaterThan(rmsBefore * 0.75);

    // Envejecimiento en XD-5500 (retention 0.5): no atenúa doblemente cinta ya grabada y sí reduce sensibilidad al grabar
    xd.setTapeAgingRetentionFactor(0.5);
    xd.setTapeProfile('tdk-sa', 0.5, 0.5, []);
    xd.transport.seekToMeters(0.025);
    xd.transport.pressPlay();
    const outPreRecordedAfterAging: number[] = [];
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.4); i++) {
      const pos = xd.transport.getPositionMeters();
      const step = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      if (pos >= 0.032 && pos <= 0.055) {
        outPreRecordedAfterAging.push(step.trackOuts[0]);
      }
    }
    xd.transport.pressStop();
    const rmsPreAfterAging = measureRms(new Float32Array(outPreRecordedAfterAging));
    expect(rmsPreAfterAging / rmsBefore).toBeGreaterThan(0.92);

    // Al grabar sobre cinta envejecida (retention 0.5), la señal impresa y reproducida cae proporcionalmente
    xd.tape.eraseRange(2, 0, xd.tape.totalSamplesPerTrack, 0);
    const recAged = structuredClone(xdBase);
    recAged.channels[2].mode = 'rec';
    recAged.dolbyBEnabled = false;
    xd.applySessionState(recAged);
    xd.setTapeAgingRetentionFactor(0.5);
    xd.transport.seekToMeters(0);
    xd.transport.pressRecord();
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.6); i++) {
      const s = 0.09 * Math.sin(omega1k * i);
      xd.processSample(0, 0, s, 0, 0, 0, 0, 0, true);
    }
    xd.transport.pressStop();
    const pbAgedRec = structuredClone(xdBase);
    pbAgedRec.channels[2].mode = 'play';
    pbAgedRec.dolbyBEnabled = false;
    xd.applySessionState(pbAgedRec);
    xd.transport.seekToMeters(0.015);
    xd.transport.pressPlay();
    const outAgedRec: number[] = [];
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.35); i++) {
      const pos = xd.transport.getPositionMeters();
      const step = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      if (pos >= 0.025 && pos <= 0.045) {
        outAgedRec.push(step.trackOuts[2]);
      }
    }
    xd.transport.pressStop();
    const rmsAgedRec = measureRms(new Float32Array(outAgedRec));
    expect(rmsAgedRec / rmsBefore).toBeGreaterThan(0.4);
    expect(rmsAgedRec / rmsBefore).toBeLessThan(0.62);

    // 8.2 XA-5500 Stereo Deck: defectos y coercivityRetention sin romper 120 µs / 70 µs
    const deck = new ClarionXa5500StereoDeck({ sampleRate: PROJECT_SAMPLE_RATE });
    const deckDef = createDefaultClarion5500SystemSessionExtension().xa5500.stereoDeck;
    deck.applyState({
      ...deckDef,
      tapeSelector: 'normal',
      formulationId: 'tdk-d',
      tapeSpeedIps: 1.875,
      dolbyBEnabled: false,
      recordMuteActive: false,
    });
    expect(getFormulationAndEqForTapeSelector('normal').deckEqMicroseconds).toBe(120);
    deck.transport.seekToMeters(0);
    deck.transport.pressRecord();
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 1.8); i++) {
      const s = 0.09 * Math.sin(omega1k * i);
      deck.processSample(s, s, true);
    }
    deck.transport.pressStop();

    deck.setCassetteProfile(1.0, [
      {
        id: 'def-xa-drop',
        type: 'severe-loss',
        position: 0.035,
        length: 0.02,
        severity: 0.95,
        affectedTracks: [1],
      },
    ]);
    deck.transport.seekToMeters(0.015);
    deck.transport.pressPlay();
    const deckClean: number[] = [];
    const deckDropL: number[] = [];
    const deckCleanR: number[] = [];
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 1.0); i++) {
      const pos = deck.transport.getPositionMeters();
      const o = deck.processSample(0, 0, true);
      if (pos >= 0.02 && pos <= 0.03) {
        deckClean.push(o.outL);
      } else if (pos >= 0.04 && pos <= 0.05) {
        deckDropL.push(o.outL);
        deckCleanR.push(o.outR);
      }
    }
    deck.transport.pressStop();

    const rmsDeckClean = measureRms(new Float32Array(deckClean));
    const rmsDeckDropL = measureRms(new Float32Array(deckDropL));
    const rmsDeckCleanR = measureRms(new Float32Array(deckCleanR));
    expect(rmsDeckClean).toBeGreaterThan(0.02);
    expect(rmsDeckDropL).toBeLessThan(rmsDeckClean * 0.35);
    expect(rmsDeckCleanR).toBeGreaterThan(rmsDeckClean * 0.75);

    // AudioEngine.simulateStorageAging envejece tanto cassette primario como secundario
    const engine = new AudioEngine(undefined, { machineId: 'clarion-5500' });
    engine.setCassetteFormulation('maxell-ul-ur');
    expect(engine.getClarion5500Extension().xa5500.stereoDeck.tapeSelector).toBe('cro2');
    engine.simulateStorageAging(18, 30, 75);
    expect(engine.getSnapshot().cassette.magneticState.coercivityRetention).toBeLessThan(1.0);
    expect(engine.getSecondaryCassetteState()!.magneticState.coercivityRetention).toBeLessThan(1.0);

    // WorkletProcessorCore acepta secondaryCassetteProfile sin afectar formulaciones XA-5500
    const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'clarion-5500');
    core.handleMessage({
      type: 'secondaryCassetteProfile',
      coercivityRetention: 0.78,
      defects: [
        {
          id: 'w-sec-drop',
          type: 'severe-loss',
          position: 0.02,
          length: 0.02,
          severity: 0.9,
          affectedTracks: [1, 2],
        },
      ],
    });
    engine.dispose();
  }, 25000);

  it('9. XD-5500: desplazamiento físico cabezal de borrado Ferrita -> R/P Permalloy (0.0085 m) en punch-in/punch-out y pitch -10%', () => {
    const xd = new ClarionXd5500RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const base = createDefaultClarion5500SystemSessionExtension().xd5500;
    const speed = CLARION_5500_CONFIG.xd5500.tapeSpeed.nominalSpeedMetersPerSec;
    const gapMeters = CLARION_5500_CONFIG.xd5500.heads.eraseToRecGapMeters?.value ?? 0.0085;
    expect(gapMeters).toBeCloseTo(0.0085, 5);
    const spm = PROJECT_SAMPLE_RATE / speed;

    // Sembrar señal previa uniforme de referencia en [0, 0.12] m
    const totalPre = Math.floor(0.12 * spm);
    for (let s = 0; s < totalPre; s++) {
      xd.tape.writeSample(0, s, 0.08 * Math.sin((2 * Math.PI * 500 * s) / PROJECT_SAMPLE_RATE));
    }

    const measureTapeRegionRms = (startM: number, endM: number): number => {
      const i0 = Math.floor(startM * spm);
      const i1 = Math.floor(endM * spm);
      let sum = 0;
      const n = Math.max(1, i1 - i0);
      for (let i = i0; i < i1; i++) {
        const v = xd.tape.readSample(0, i);
        sum += v * v;
      }
      return Math.sqrt(sum / n);
    };

    const preRms = measureTapeRegionRms(0.005, 0.015);
    expect(preRms).toBeGreaterThan(0.04);

    // Punch-in en 0.020 m con entrada = 0 hasta 0.040 m, luego punch-out a PLAY
    const recSt = structuredClone(base);
    recSt.channels[0].mode = 'rec';
    recSt.dolbyBEnabled = false;
    recSt.punchInArmed = true;
    xd.applySessionState(recSt);
    xd.transport.seekToMeters(0.02);
    xd.transport.pressPlay();
    // Estabilizar headEngagement a 1.0 y avanzar de 0.020 -> 0.040 m
    while (xd.transport.getPositionMeters() < 0.04) {
      const out = xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
      // Monitor de 2 cabezales con entrada = 0 permanece silencioso
      expect(Math.abs(out.trackOuts[0])).toBeLessThan(1e-5);
    }
    // Punch-out en 0.040 m
    const playSt = structuredClone(recSt);
    playSt.punchInArmed = false;
    playSt.channels[0].mode = 'play';
    xd.applySessionState(playSt);
    xd.transport.pressStop();

    // < 0.020 m: intacto
    expect(measureTapeRegionRms(0.005, 0.015)).toBeCloseTo(preRms, 4);
    // [0.020, 0.026] m (dentro del gap inicial de 0.0085 m sin haber pasado por borrado): conserva flujo previo
    expect(measureTapeRegionRms(0.0205, 0.026)).toBeGreaterThan(preRms * 0.8);
    // [0.030, 0.039] m: borrado por el cabezal de ferrita
    expect(measureTapeRegionRms(0.030, 0.039)).toBeLessThan(preRms * 0.05);
    // [0.041, 0.047] m (delante del R/P al hacer punch-out, alcanzado por cabezal de ferrita): borrado
    expect(measureTapeRegionRms(0.041, 0.047)).toBeLessThan(preRms * 0.05);
    // >= 0.052 m (más allá de punchOut + 0.0085 m): intacto
    expect(measureTapeRegionRms(0.052, 0.07)).toBeCloseTo(preRms, 4);

    // Grabación continua a -10% pitch sobre cinta limpia no duplica muestras (targetIdx === prevIdx)
    xd.tape.eraseRange(1, 0, xd.tape.totalSamplesPerTrack, 0);
    const pitchSt = structuredClone(base);
    pitchSt.channels[1].mode = 'rec';
    pitchSt.dolbyBEnabled = false;
    pitchSt.pitchFraction = -0.1;
    xd.applySessionState(pitchSt);
    xd.transport.seekToMeters(0.01);
    xd.transport.pressRecord();
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.25); i++) {
      xd.processSample(0, 0.05, 0, 0, 0, 0, 0, 0, true);
    }
    xd.transport.pressStop();
    const sMid = Math.floor(0.02 * spm);
    let maxWritten = 0;
    for (let i = sMid; i < sMid + 200; i++) {
      maxWritten = Math.max(maxWritten, Math.abs(xd.tape.readSample(1, i)));
    }
    expect(maxWritten).toBeGreaterThan(0.01);
    expect(maxWritten).toBeLessThan(0.085); // Sin doble suma al repetir índice entero
  }, 20000);

  it('10. XA-5500: entrada AUX rutea exclusivamente a extLineIn (1.0x sin *0.35) o XD Mix Out sin mezcla espuria', () => {
    const mixer = new ClarionXa5500MixerUnit(PROJECT_SAMPLE_RATE);
    const st = createDefaultClarion5500SystemSessionExtension().xa5500;
    st.masterLevel = 0.75;
    st.graphicEqEnabled = false;
    st.echo.mode = 'off';
    st.rhythm.running = false;
    st.channels = st.channels.map((ch, idx) => ({
      ...ch,
      inputSource: idx === 0 ? ('aux' as const) : ('off' as const),
      fader: 0.75,
      pan: 0,
      mute: false,
    })) as Clarion5500SystemSessionExtension['xa5500']['channels'];
    mixer.applyState(st, true);

    // 10.1 Con xdMixOutConnected = false: usa extLineIn[0] a ganancia unitaria (sin *0.35) y sin bleed de xdMixOut
    let sumExtOnly = 0;
    let sumBleedCheck = 0;
    const n = 1024;
    for (let i = 0; i < n; i++) {
      const sExt = 0.08 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      const o1 = mixer.processSample({
        xdTrackOuts: [0, 0, 0, 0],
        extLineIn: [sExt, 0, 0, 0],
        xdSendBusIn: 0,
        xdMixOutL: 0.4,
        xdMixOutR: 0.4,
        xdMixOutConnected: false,
        stereoDeckPbL: 0,
        stereoDeckPbR: 0,
        monitorFromStereoDeck: false,
      });
      if (i > 128) sumExtOnly += o1.masterOutL * o1.masterOutL;

      const o2 = mixer.processSample({
        xdTrackOuts: [0, 0, 0, 0],
        extLineIn: [0, 0, 0, 0],
        xdSendBusIn: 0,
        xdMixOutL: 0.4,
        xdMixOutR: 0.4,
        xdMixOutConnected: false,
        stereoDeckPbL: 0,
        stereoDeckPbR: 0,
        monitorFromStereoDeck: false,
      });
      if (i > 128) sumBleedCheck += o2.masterOutL * o2.masterOutL;
    }
    const rmsExtUnit = Math.sqrt(sumExtOnly / (n - 128));
    expect(rmsExtUnit).toBeGreaterThan(0.035); // Ganancia ~0.08 * cos(pi/4) ≈ 0.056 (nunca * 0.35 ≈ 0.019)
    expect(Math.sqrt(sumBleedCheck / (n - 128))).toBeLessThan(1e-6);

    // 10.2 Con xdMixOutConnected = true: usa xdMixOutL sin bleed de extLineIn
    let sumXdMix = 0;
    let sumExtBleed = 0;
    for (let i = 0; i < n; i++) {
      const sMix = 0.08 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      const o3 = mixer.processSample({
        xdTrackOuts: [0, 0, 0, 0],
        extLineIn: [0.4, 0, 0, 0],
        xdSendBusIn: 0,
        xdMixOutL: sMix,
        xdMixOutR: 0,
        xdMixOutConnected: true,
        stereoDeckPbL: 0,
        stereoDeckPbR: 0,
        monitorFromStereoDeck: false,
      });
      if (i > 128) sumXdMix += o3.masterOutL * o3.masterOutL;

      const o4 = mixer.processSample({
        xdTrackOuts: [0, 0, 0, 0],
        extLineIn: [0.4, 0, 0, 0],
        xdSendBusIn: 0,
        xdMixOutL: 0,
        xdMixOutR: 0,
        xdMixOutConnected: true,
        stereoDeckPbL: 0,
        stereoDeckPbR: 0,
        monitorFromStereoDeck: false,
      });
      if (i > 128) sumExtBleed += o4.masterOutL * o4.masterOutL;
    }
    expect(Math.sqrt(sumXdMix / (n - 128))).toBeGreaterThan(0.035);
    expect(Math.sqrt(sumExtBleed / (n - 128))).toBeLessThan(1e-6);
  }, 20000);
});
