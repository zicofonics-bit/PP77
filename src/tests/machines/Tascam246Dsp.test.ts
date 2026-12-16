import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PROJECT_PCM_BIT_DEPTH, PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassetteDurationMinutesForSpeed } from '../../cassette/CassetteFormat';
import { App } from '../../app/App';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { ParametricEq246 } from '../../dsp/equalizers/ParametricEq246';
import { PermalloyHeadStage } from '../../dsp/heads/HeadStage';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { Preamp246 } from '../../dsp/preamps/Preamp246';
import { NOMINAL_0VU_INTERNAL, TascamPreamp } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { resolveEqualizerModuleConfig, resolvePreampModuleConfig } from '../../machines/HardwareModuleCatalog';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TASCAM_246_HARDWARE_CONFIG } from '../../machines/tascam246/Tascam246Config';
import { resolveTascam246RecordingRouting } from '../../machines/tascam246/Tascam246Routing';
import { MixerChannel } from '../../mixer/Channel';
import { createInitialSessionForMachine, normalizeLoadedSession } from '../../session/Session';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';
import { CassetteBay244 } from '../../ui/cassette/CassetteBay244';
import { MeterBridge244 } from '../../ui/meters/MeterBridge244';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { MasterCuePanel244 } from '../../ui/mixer/MasterCuePanel244';
import { TransportPanel244 } from '../../ui/transport/TransportPanel244';

function measureGainDb(fn: (x: number) => number, freqHz: number, sr = PROJECT_SAMPLE_RATE): number {
  const settle = Math.floor(sr * 0.14);
  const measure = Math.floor(sr * 0.08);
  const amp = 0.035;
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sr);
    const y = fn(x);
    if (i >= settle) {
      inSq += x * x;
      outSq += y * y;
    }
  }
  return 20 * Math.log10(Math.max(1e-12, Math.sqrt(outSq / measure)) / Math.max(1e-12, Math.sqrt(inSq / measure)));
}

describe('CATSAM 246 (1985) — Arquitectura, PRE/EQ NJM4560, 6 Canales, Velocidad Dual, Transporte y dbx II', () => {
  it('1. Especificación hardware CATSAM 246: 6 canales, 4 pistas, Line B en Ch 5–6, 2 Aux, ±12 dB EQ y 1⅞ / 3¾ ips', () => {
    const hw = TASCAM_246_HARDWARE_CONFIG;
    expect(hw.identity.machineId).toBe('tascam-246');
    expect(hw.identity.shortName).toBe('CATSAM 246');
    expect(hw.identity.releaseYear).toBe(1985);

    expect(hw.controls.channelCount).toBe(6);
    expect(hw.controls.trackCount).toBe(4);
    expect(hw.controls.auxSendCount).toBe(2);
    expect(hw.controls.trackAssignButtonCount).toBe(4);
    expect(hw.controls.hasLineBInputs).toBe(true);
    expect(hw.controls.lineBChannelNumbers).toEqual([5, 6]);
    expect(hw.controls.hasDualTapeSpeed).toBe(true);
    expect(hw.controls.hasPitchEnableSwitch).toBe(true);
    expect(hw.controls.hasMemorySearch).toBe(true);
    expect(hw.controls.hasZeroReturnPlayMode).toBe(true);
    expect(hw.controls.hasRehearsalRepeat).toBe(true);
    expect(hw.controls.hasRearDbxSwitches).toBe(true);
    expect(hw.controls.hasRearTrack4DbxSyncBypass).toBe(true);

    expect(hw.preamp.topology).toBe('discrete-fet-njm4560');
    expect(hw.equalizer.lowMidMinHz.value).toBe(62);
    expect(hw.equalizer.lowMidMaxHz.value).toBe(1500);
    expect(hw.equalizer.midHighMinHz.value).toBe(1000);
    expect(hw.equalizer.midHighMaxHz.value).toBe(8000);
    expect(hw.equalizer.gainRangeDb.value).toBe(12);
    expect(hw.transport.pitchRangeFraction.value).toBe(0.12);
    expect(hw.noiseReduction.system).toBe('dbx-type-ii');
    expect(hw.validationTargets.publishedSnrDbxIhfADb.value).toBe(95);
  });

  it('2. PRE y EQ del 246 son circuitos y clases independientes del 244 (NJM4560D/DX vs NJM072D; ±12 dB vs ±15 dB)', () => {
    // 2A. Preamplificadores independientes + Line B dedicada (28 kΩ) en Ch 5–6
    const pre246 = new Preamp246(PROJECT_SAMPLE_RATE, TASCAM_246_HARDWARE_CONFIG.preamp);
    const pre244 = new TascamPreamp(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.preamp);
    expect(pre246.topology).toBe('discrete-fet-njm4560');
    expect(pre244.topology).toBe('diff-jfet-opamp');

    pre246.setTrimDb(24, true);
    pre244.setTrimDb(24, true);
    // Line B debe ignorar TRIM 24 dB y aplicar exclusivamente lineBGain
    let lineBMidRms = 0;
    let micMidRms = 0;
    const probeAmp = NOMINAL_0VU_INTERNAL * 0.05;
    for (let i = 0; i < 1024; i++) {
      const s = probeAmp * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      const yLineB = pre246.processLineBSample(s, 1.0);
      const yMic = pre246.processSample(s, true);
      if (i >= 512) {
        lineBMidRms += yLineB * yLineB;
        micMidRms += yMic * yMic;
      }
    }
    expect(Math.sqrt(micMidRms / 512) / Math.sqrt(lineBMidRms / 512)).toBeCloseTo(
      Math.pow(10, 24 / 20),
      0
    );

    // 2B. Ecualizador 246 respeta bandas 62 Hz–1,5 kHz / 1–8 kHz y límite estricto ±12 dB frente a ±15 dB del 244
    const eq246 = new ParametricEq246(PROJECT_SAMPLE_RATE, TASCAM_246_HARDWARE_CONFIG.equalizer);
    const eq244 = new ParametricEq244(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.equalizer);

    // Pedimos +15 dB en ambos: eq246 debe acotar a +12 dB mientras eq244 alcanza +15 dB
    eq246.update(400, 15, 4000, 0, true);
    eq244.update(400, 15, 4000, 0, true);
    const g246Lo = measureGainDb((x) => eq246.processSample(x), 400);
    const g244Lo = measureGainDb((x) => eq244.processSample(x), 400);
    expect(g246Lo).toBeGreaterThan(11.3);
    expect(g246Lo).toBeLessThan(12.6);
    expect(g244Lo).toBeGreaterThan(14.3);

    eq246.update(400, 0, 4000, -15, true);
    const g246HiCut = measureGainDb((x) => eq246.processSample(x), 4000);
    expect(g246HiCut).toBeLessThan(-11.3);
    expect(g246HiCut).toBeGreaterThan(-12.6);

    // 2C. Intercambio independiente PRE/EQ dentro de C.A.S.E. (ej. PRE 246 + EQ 144)
    const chMixed = new MixerChannel(
      PROJECT_SAMPLE_RATE,
      {
        id: 1,
        inputSelect: 'tape',
        trimDb: 0,
        eqLowMidFreqHz: 100,
        eqLowMidGainDb: 9,
        eqMidHighFreqHz: 10000,
        eqMidHighGainDb: 0,
        auxMode: 'off',
        auxGain: 0,
        auxPan: 0,
        fader: 0.75,
        pan: 0,
        busLAssign: 'off',
        busRAssign: 'off',
        tapeCueGain: 0.75,
        tapeCuePan: 0,
        preampModelId: 'tascam-246',
        eqModelId: 'teac-144',
      },
      {
        machineId: 'tascam-246',
        preamp: resolvePreampModuleConfig('tascam-246').config,
        equalizer: resolveEqualizerModuleConfig('tascam-246').config,
      }
    );
    expect(chMixed.preamp.topology).toBe('discrete-fet-njm4560');
    expect(chMixed.eq.topology).toBe('two-band-shelving');
    const bassShelf = measureGainDb((x) => chMixed.processSample(x).postEqSample, 60);
    expect(bassShelf).toBeGreaterThan(7.5);
  });

  it('3. Consola 6 canales: PGM 1–4, ley de paneo Odd/Even, 4 pistas simultáneas en SYNC y doble Aux 1 / Aux 2', () => {
    const sess = createInitialSessionForMachine({
      id: 'sess-246-routing',
      cassetteId: 'cas-246-routing',
      machineId: 'tascam-246',
    });
    expect(sess.mixer.channels).toHaveLength(6);
    expect(sess.mixer.channels[4].id).toBe(5);
    expect(sess.mixer.channels[5].id).toBe(6);

    // CH 1 asignado a PGM 1..4 simultáneamente en modo SYNC (hasta 4 pistas simultáneas en 246)
    sess.mixer.channels[0] = {
      ...sess.mixer.channels[0],
      inputSelect: 'mic-line',
      pan: 0,
      pgmAssign: [true, true, true, true],
      recArmed: true,
    };
    const r4 = resolveTascam246RecordingRouting('sync', sess.mixer.channels, 2);
    expect(r4.valid).toBe(true);
    expect(r4.armedTrackIndices).toEqual([0, 1, 2, 3]);

    // Verificar en Kernel que CH5 (Line B, Pan R = +1.0) y AUX 2 PRE alimentan pistas Even y salida Aux 2 / Master
    const lenM = 15 * TASCAM_246_HARDWARE_CONFIG.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const tape = new SparseTapeMedium(
      lenM,
      TASCAM_246_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const transport = new TransportEngine(
      lenM,
      TASCAM_246_HARDWARE_CONFIG.transport,
      TASCAM_246_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      TASCAM_246_HARDWARE_CONFIG.controls
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, TASCAM_246_HARDWARE_CONFIG);
    kernel.setDbxEnabled(false);
    kernel.setMonitoringMode('remix');
    kernel.setMasterFader(0.7, true);
    kernel.setAuxReturnGain(0.8, true);

    // Canal 5 en Line B con Aux 2 PRE activado y PGM 1+2 con paneo a la derecha (Odd silencioso, Even activo)
    const ch5State = {
      ...sess.mixer.channels[4],
      inputSelect: 'line-b' as const,
      lineBGain: 0.85,
      fader: 0.8,
      pan: 1.0, // Todo hacia Even (Pistas 2/4)
      auxMode: 'off' as const,
      auxGain: 0,
      aux2Mode: 'pre' as const,
      aux2Gain: 0.9,
      aux2Pan: 0,
      pgmAssign: [true, true, false, false] as [boolean, boolean, boolean, boolean],
      recArmed: true,
    };
    kernel.setChannelState(4, ch5State, true);
    transport.pressRecord();

    const n = 2048;
    const empty = new Float32Array(n);
    const ch5In = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      ch5In[i] = NOMINAL_0VU_INTERNAL * 0.5 * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE);
    }
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const auxOut1L = new Float32Array(n);
    const auxOut1R = new Float32Array(n);
    const auxOut2L = new Float32Array(n);
    const auxOut2R = new Float32Array(n);

    // Procesar algunos bloques para asentar y grabar en cinta
    for (let b = 0; b < 8; b++) {
      transport.step(n / PROJECT_SAMPLE_RATE);
      kernel.processBlock({
        inputs: [empty, empty, empty, empty, ch5In, empty],
        outputs: [outL, outR],
        auxOutputs: [auxOut1L, auxOut1R],
        auxOutputs2: [auxOut2L, auxOut2R],
        blockSize: n,
      });
    }

    // Pan = +1 -> Pista 1 (odd) casi muda (~0), Pista 2 (even) con señal grabada en cinta
    let sqT1 = 0;
    let sqT2 = 0;
    const endSample = Math.floor(transport.getPositionMeters() / TASCAM_246_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec * PROJECT_SAMPLE_RATE);
    const startSample = Math.max(0, endSample - n);
    for (let s = startSample; s < endSample; s++) {
      const a = tape.readSample(0, s);
      const b = tape.readSample(1, s);
      sqT1 += a * a;
      sqT2 += b * b;
    }
    const rmsTrack1 = Math.sqrt(sqT1 / Math.max(1, endSample - startSample));
    const rmsTrack2 = Math.sqrt(sqT2 / Math.max(1, endSample - startSample));
    expect(rmsTrack2).toBeGreaterThan(0.005);
    expect(rmsTrack2).toBeGreaterThan(rmsTrack1 * 10);

    // AUX 2 PRE debe entregar señal en auxOutputs2 mientras AUX 1 está OFF
    const rmsAux2 = Math.sqrt(auxOut2R.reduce((a, v) => a + v * v, 0) / n);
    const rmsAux1 = Math.sqrt(auxOut1R.reduce((a, v) => a + v * v, 0) / n);
    expect(rmsAux2).toBeGreaterThan(0.004);
    expect(rmsAux2).toBeGreaterThan(rmsAux1 * 100);
    expect(rmsAux1).toBeLessThan(1e-5);
  });

  it('4. Velocidades duales 1⅞ y 3¾ ips, Pitch ±12% ON/OFF, Memory, Search, RTZ Play/Stop, Rehearsal y dbx II por pares/Track 4 Sync', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246' });

    // Duración C-60: 15 min @ 3.75 ips -> 30 min @ 1.875 ips
    expect(engine.getSnapshot().session.transport.tapeSpeedIps).toBe(3.75);
    expect(getCassetteDurationMinutesForSpeed('C-60', 0.09525)).toBeCloseTo(15, 4);
    expect(getCassetteDurationMinutesForSpeed('C-60', 0.047625)).toBeCloseTo(30, 4);

    engine.setTapeSpeedIps(1.875);
    expect(engine.getSnapshot().session.transport.tapeSpeedIps).toBe(1.875);
    expect(engine.getSnapshot().cassette.durationMinutes).toBeCloseTo(30, 4);

    // Pitch ±12% con interruptor ON/OFF
    engine.setPitch(0.2); // Debe acotar a +12%
    expect(engine.getSnapshot().session.transport.pitchFraction).toBeCloseTo(0.12, 6);
    engine.setPitchEnabled(false);
    expect(engine.getSnapshot().session.transport.pitchEnabled).toBe(false);

    // Memory SET / CLR / SEARCH + RTZ Stop/Play + Rehearsal
    engine.seekToMeters(14.5);
    engine.setMemoryAtCurrentPosition();
    expect(engine.getSnapshot().session.transport.memoryMeters).toBeCloseTo(14.5, 4);

    engine.setZeroReturnMode('play');
    engine.setRehearsalEnabled(true);
    expect(engine.getSnapshot().session.transport.zeroReturnMode).toBe('play');
    expect(engine.getSnapshot().session.transport.rehearsalEnabled).toBe(true);

    // TransportEngine: SEARCH_MEMORY avanza/retrocede hasta memoria y detiene en memoryMeters
    const transport = new TransportEngine(
      85.725,
      TASCAM_246_HARDWARE_CONFIG.transport,
      TASCAM_246_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      TASCAM_246_HARDWARE_CONFIG.controls
    );
    transport.seekToMeters(10);
    transport.setMemoryAtCurrentPosition();
    transport.seekToMeters(25);
    transport.pressSearchMemory();
    expect(transport.getSnapshot().state).toBe('SEARCH_MEMORY');
    for (let i = 0; i < 600; i++) transport.step(0.05);
    expect(transport.getSnapshot().state).toBe('STOP');
    expect(transport.getSnapshot().positionMeters).toBeCloseTo(10, 1);

    // Zero Return en modo PLAY auto-inicia reproducción al alcanzar ZERO
    transport.setZeroReturnMode('play');
    transport.seekToMeters(2);
    transport.resetZeroCounter();
    transport.seekToMeters(8);
    transport.pressZeroReturn();
    for (let i = 0; i < 600; i++) transport.step(0.05);
    expect(transport.getSnapshot().state).toBe('PLAY');

    // dbx II trasero por pares 1-2 / 3-4 y Track 4 Sync bypass
    engine.setDbxTrackSwitches({ tracks12: true, tracks34: false, track4SyncBypass: true });
    let snap = engine.getSnapshot();
    expect(snap.session.mixer.dbxTracks12Enabled).toBe(true);
    expect(snap.session.mixer.dbxTracks34Enabled).toBe(false);
    expect(snap.session.mixer.dbxTrack4SyncBypass).toBe(true);

    // Persistencia JSON portable conserva configuración completa del 246
    const exported = exportPortableSessionPackage(snap.session, engine.getCassetteBundle());
    const parsed = parsePortableSessionPackage(exported);
    const norm = normalizeLoadedSession(parsed.session);
    expect(norm.machineId).toBe('tascam-246');
    expect(norm.mixer.channels).toHaveLength(6);
    expect(norm.transport.tapeSpeedIps).toBe(1.875);
    expect(norm.transport.zeroReturnMode).toBe('play');
    expect(norm.mixer.dbxTracks34Enabled).toBe(false);
    expect(norm.mixer.dbxTrack4SyncBypass).toBe(true);

    // Aislamiento al cambiar entre 246 -> 244 -> 246
    engine.selectMachine('tascam-244');
    expect(engine.getSnapshot().session.mixer.channels).toHaveLength(4);
    engine.selectMachine('tascam-246');
    snap = engine.getSnapshot();
    expect(snap.session.mixer.channels).toHaveLength(6);
    expect(snap.session.transport.tapeSpeedIps).toBe(1.875);

    // Render mixdown 48kHz / 24-bit válido en CATSAM 246
    const mix = engine.renderStereoMixdown('Verificacion 246');
    const wavBuf =
      typeof mix.wavBlob.arrayBuffer === 'function'
        ? await mix.wavBlob.arrayBuffer()
        : await new Response(mix.wavBlob).arrayBuffer();
    const dv = new DataView(wavBuf);
    expect(dv.getUint32(24, true)).toBe(PROJECT_SAMPLE_RATE);
    expect(dv.getUint16(34, true)).toBe(PROJECT_PCM_BIT_DEPTH);

    engine.dispose();
  }, 30000);

  it('5. Interfaz CATSAM 246 renderiza 6 canales, Line B en Ch 5-6, PGM 1-4, Aux 2, velocidad dual, autolocator y dbx 1-2/3-4', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246' });
    const snap = engine.getSnapshot();
    const { session, cassette, reelGeometry, telemetry, hardwareConfig } = snap;

    const appHtml = renderToStaticMarkup(React.createElement(App));
    expect(appHtml).toContain('CATSAM 246 (1985)');

    // Canal 5 con Line B, Aux 2 y 4 botones PGM 1..4
    const ch5Html = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 4,
        state: session.mixer.channels[4],
        allChannels: session.mixer.channels,
        recordingMode: session.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(ch5Html).toContain('CH 5');
    expect(ch5Html).toContain('data-testid="channel-5-input-line-b-btn"');
    expect(ch5Html).toContain('LINE B');
    expect(ch5Html).not.toContain('data-testid="channel-5-import-folder-btn"');
    expect(ch5Html).toContain('AUX 1 (EFF1)');
    expect(ch5Html).toContain('AUX 2 (MON)');
    expect(ch5Html).toContain('data-testid="channel-5-pgm-1-btn"');
    expect(ch5Html).toContain('data-testid="channel-5-pgm-2-btn"');
    expect(ch5Html).toContain('data-testid="channel-5-pgm-3-btn"');
    expect(ch5Html).toContain('data-testid="channel-5-pgm-4-btn"');
    expect(ch5Html).toContain('±12');

    // Canales compactos para que los 6 entren en pantalla sin scroll ni reducir fader, botones o knobs
    expect(ch5Html).toContain('min-w-[122px]');
    expect(ch5Html).toContain('w-[18px]');
    expect(ch5Html).toContain('w-[38px]');
    expect(ch5Html).toContain('w-[18px] h-[16px]');
    expect(ch5Html).toContain('w-[28px] h-[24px]');
    expect(ch5Html).toContain('width:29px;height:29px');

    // Paleta visual exclusiva de CATSAM 246: trims rojos, EQs naranja, Aux gris claro, FX A verde, FX B azul marino y Pan gris oscuro
    expect(ch5Html).toContain('var(--case-cap-red)');
    expect(ch5Html).toContain('var(--case-cap-amber)');
    expect(ch5Html).toContain('var(--case-cap-light-grey)');
    expect(ch5Html).toContain('var(--case-cap-green)');
    expect(ch5Html).toContain('var(--case-cap-navy)');
    expect(ch5Html).toContain('var(--case-cap-dark)');
    expect(ch5Html).not.toContain('var(--case-cap-blue)');
    expect(ch5Html).not.toContain('var(--case-cap-dark-blue)');
    expect(ch5Html).not.toContain('var(--case-cap-silver)');

    const masterHtml = renderToStaticMarkup(
      React.createElement(MasterCuePanel244, {
        monitoringMode: session.monitoringMode,
        masterFader: session.mixer.masterFader,
        auxReturnGain: session.auxReturnGain ?? 0,
        auxLoopback: session.auxLoopback ?? false,
        phonesLevel: session.phonesLevel ?? 0.5,
        hardwareConfig,
        onChangeMonitoringMode: vi.fn(),
        onChangeMasterFader: vi.fn(),
        onChangeAuxReturnGain: vi.fn(),
        onToggleAuxLoopback: vi.fn(),
        onChangePhonesLevel: vi.fn(),
      })
    );
    expect(masterHtml).toContain('var(--case-cap-light-grey)');
    expect(masterHtml).toContain('var(--case-fader-cap-master)');

    // MeterBridge con switches dbx 1-2, 3-4 y Track 4 Sync
    const meterHtml = renderToStaticMarkup(
      React.createElement(MeterBridge244, {
        telemetry,
        dbxEnabled: true,
        dbxTracks12Enabled: true,
        dbxTracks34Enabled: true,
        dbxTrack4SyncBypass: false,
        recordingMode: session.recordingMode,
        micConnected: false,
        availablePhysicalInputs: 2,
        hardwareConfig,
        channels: session.mixer.channels,
        onToggleDbx: vi.fn(),
        onChangeDbxSwitches: vi.fn(),
        onChangeRecordingMode: vi.fn(),
        onConnectMicrophone: vi.fn(),
        onTriggerSynthNote: vi.fn(),
      })
    );
    expect(meterHtml).toContain('data-testid="dbx-pair-12-btn"');
    expect(meterHtml).toContain('data-testid="dbx-pair-34-btn"');
    expect(meterHtml).toContain('data-testid="dbx-t4-sync-btn"');

    // CassetteBay con selector 1⅞ / 3¾ ips y Pitch ON/OFF
    const bayHtml = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette,
        transport: session.transport,
        reelGeometry,
        tracks: session.tracks,
        hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onTogglePitchEnabled: vi.fn(),
        onChangeTapeSpeed: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );
    expect(bayHtml).toContain('data-testid="tape-speed-1875-btn"');
    expect(bayHtml).toContain('data-testid="tape-speed-375-btn"');
    expect(bayHtml).toContain('data-testid="pitch-enable-btn"');

    // TransportPanel con autolocator (MEM SET, SEARCH, RTZ PLAY/STOP, REHEARSAL)
    const transportHtml = renderToStaticMarkup(
      React.createElement(TransportPanel244, {
        transport: session.transport,
        pedalArmed: false,
        recordingError: null,
        hardwareConfig,
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onRecordReady: vi.fn(),
        onRecordOrPunchIn: vi.fn(),
        onZeroReturn: vi.fn(),
        onSetMemory: vi.fn(),
        onClearMemory: vi.fn(),
        onSearchMemory: vi.fn(),
        onChangeZeroReturnMode: vi.fn(),
        onToggleRehearsal: vi.fn(),
      })
    );
    expect(transportHtml).toContain('data-testid="transport-mem-set-btn"');
    expect(transportHtml).toContain('data-testid="transport-search-mem-btn"');
    expect(transportHtml).toContain('data-testid="transport-rtz-mode-btn"');
    expect(transportHtml).toContain('data-testid="transport-rehearsal-btn"');

    engine.dispose();
  });

  it('6. Cabezal Hard Permalloy laminado 246 vs 244: gap 2,35 µm (~18 kHz), menor head-bump (+0,55 dB), aislamiento -78 dB, mejor estabilidad de azimut y 4 pistas simultáneas', () => {
    const hw246 = TASCAM_246_HARDWARE_CONFIG;
    const hw244 = TASCAM_244_HARDWARE_CONFIG;

    // 6A. Mantiene 4 pistas de grabación simultánea y especifica el cabezal Hard Permalloy laminado
    expect(hw246.recording.maxSimultaneousRecordings.sync).toBe(4);
    expect(hw246.recording.maxSimultaneousRecordings['four-channel']).toBe(4);
    expect(hw246.heads.recPlayMaterial.value).toContain('Hard Permalloy');
    expect(hw246.heads.effectiveGapMeters.value).toBeCloseTo(2.35e-6, 9);
    expect(hw246.heads.headBumpGainDb?.value).toBeCloseTo(0.55, 4);
    expect(hw246.heads.crosstalkFloorDb.value).toBe(78);
    expect(hw246.heads.azimuthSensitivityScale?.value).toBeCloseTo(0.65, 4);

    // 6B. Respuesta en etapa de cabezal: mayor corte Wallace (~18 kHz vs ~13.2 kHz), menor head-bump (68 Hz) y mejor resiliencia de azimut
    const head246 = new PermalloyHeadStage(PROJECT_SAMPLE_RATE, {
      nominalSpeedMetersPerSec: hw246.tapeSpeed.nominalSpeedMetersPerSec,
      effectiveGapMeters: hw246.heads.effectiveGapMeters.value,
      headBumpFreqHz: hw246.heads.headBumpFreqHz?.value,
      headBumpGainDb: hw246.heads.headBumpGainDb?.value,
      nominalAzimuthLossDb: hw246.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: hw246.heads.azimuthSensitivityScale?.value,
    });
    const head244 = new PermalloyHeadStage(PROJECT_SAMPLE_RATE, {
      nominalSpeedMetersPerSec: hw244.tapeSpeed.nominalSpeedMetersPerSec,
      effectiveGapMeters: hw244.heads.effectiveGapMeters.value,
    });

    expect(head246.getEffectiveGapCutoffHz()).toBeGreaterThan(17500);
    expect(head246.getEffectiveGapCutoffHz()).toBeLessThan(18500);
    expect(head244.getEffectiveGapCutoffHz()).toBeLessThan(13600);

    const g16kHead246 = measureGainDb((x) => head246.processPlaybackSample(x), 16000);
    const g16kHead244 = measureGainDb((x) => head244.processPlaybackSample(x), 16000);
    expect(g16kHead246).toBeGreaterThan(g16kHead244 + 1.8);
    expect(g16kHead246).toBeGreaterThan(-2.6);

    const g68Head246 = measureGainDb((x) => head246.processPlaybackSample(x), 68);
    const g68Head244 = measureGainDb((x) => head244.processPlaybackSample(x), 68);
    expect(g68Head246).toBeLessThan(g68Head244 - 0.35);

    // Con error de azimut del casete (4 dB), el cabezal laminado del 246 conserva mejor agudos a 10 kHz
    head246.updateDynamicHeadGeometry(1.0, hw246.tapeSpeed.nominalSpeedMetersPerSec, 0, true, 4.0);
    head244.updateDynamicHeadGeometry(1.0, hw244.tapeSpeed.nominalSpeedMetersPerSec, 0, true, 4.0);
    expect(head246.getEffectiveAzimuthLossDb()).toBeLessThan(head244.getEffectiveAzimuthLossDb());
    const g10kAz246 = measureGainDb((x) => head246.processPlaybackSample(x), 10000);
    const g10kAz244 = measureGainDb((x) => head244.processPlaybackSample(x), 10000);
    expect(g10kAz246).toBeGreaterThan(g10kAz244 + 1.2);

    // 6C. Integración completa en Tascam244DspKernel: mejor extensión 16 kHz y menor crosstalk inter-pista en reproducción real
    const measureKernelPlaybackTrack1AndBleed2 = (hw: typeof hw246 | typeof hw244, freqHz: number) => {
      const lenM = 12 * hw.tapeSpeed.nominalSpeedMetersPerSec;
      const tape = new SparseTapeMedium(lenM, hw.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
      const total = PROJECT_SAMPLE_RATE * 2;
      const sig = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        sig[i] = NOMINAL_0VU_INTERNAL * 1.5 * Math.sin((2 * Math.PI * freqHz * i) / PROJECT_SAMPLE_RATE);
      }
      tape.writeBlock(0, 0, sig, total);

      const transport = new TransportEngine(
        lenM,
        hw.transport,
        hw.cassette.defaultFormatSpec,
        hw.controls
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, hw);
      kernel.setDbxEnabled(false);
      transport.pressPlay();

      const bs = 256;
      const empty = new Float32Array(bs);
      const tOut0 = new Float32Array(bs);
      const tOut1 = new Float32Array(bs);
      const tOut2 = new Float32Array(bs);
      const tOut3 = new Float32Array(bs);
      const monL = new Float32Array(bs);
      const monR = new Float32Array(bs);

      const settleBlocks = 80; // ~0.427s -> well past 0.18s capstan & 0.14s head actuation ramp
      const totalBlocks = 140;
      const winLen = (totalBlocks - settleBlocks) * bs;
      const omega = (2 * Math.PI * freqHz) / PROJECT_SAMPLE_RATE;
      let sq0 = 0;
      let re0 = 0;
      let im0 = 0;
      let re1 = 0;
      let im1 = 0;
      let nCount = 0;

      for (let b = 0; b < totalBlocks; b++) {
        transport.step(bs / PROJECT_SAMPLE_RATE);
        kernel.processBlock({
          inputs: [empty, empty, empty, empty, empty, empty],
          outputs: [monL, monR],
          trackOutputs: [tOut0, tOut1, tOut2, tOut3],
          blockSize: bs,
        });
        if (b >= settleBlocks) {
          for (let i = 0; i < bs; i++) {
            const w = 0.5 * (1 - Math.cos((2 * Math.PI * nCount) / Math.max(1, winLen - 1)));
            const c = Math.cos(omega * nCount);
            const s = Math.sin(omega * nCount);
            sq0 += tOut0[i] * tOut0[i];
            re0 += tOut0[i] * w * c;
            im0 -= tOut0[i] * w * s;
            re1 += tOut1[i] * w * c;
            im1 -= tOut1[i] * w * s;
            nCount++;
          }
        }
      }
      return {
        rmsTrack1: Math.sqrt(sq0 / Math.max(1, nCount)),
        tone1Amp: (4 * Math.hypot(re0, im0)) / Math.max(1, nCount),
        tone2BleedAmp: (4 * Math.hypot(re1, im1)) / Math.max(1, nCount),
      };
    };

    const hf246 = measureKernelPlaybackTrack1AndBleed2(hw246, 16000);
    const hf244 = measureKernelPlaybackTrack1AndBleed2(hw244, 16000);
    expect(hf246.rmsTrack1).toBeGreaterThan(hf244.rmsTrack1 * 1.25);

    const xtalk246 = measureKernelPlaybackTrack1AndBleed2(hw246, 1000);
    const xtalk244 = measureKernelPlaybackTrack1AndBleed2(hw244, 1000);
    const iso246Db = 20 * Math.log10(xtalk246.tone1Amp / Math.max(1e-12, xtalk246.tone2BleedAmp));
    const iso244Db = 20 * Math.log10(xtalk244.tone1Amp / Math.max(1e-12, xtalk244.tone2BleedAmp));
    expect(iso246Db).toBeGreaterThan(76);
    expect(iso246Db).toBeGreaterThan(iso244Db + 3.0);
  });
});
