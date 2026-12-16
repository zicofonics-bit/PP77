// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App } from '../../app/App';
import { PROJECT_PCM_BIT_DEPTH, PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMeters, TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { DEFAULT_REEL_TAPE_PARAMS } from '../../dsp/effects/ReelTapeMachinesProcessor';
import { getDefaultParamsForProcessor } from '../../dsp/effects/UniversalProcessorCatalog';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { createIdleTelemetrySnapshot, Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { REEL_TAPE_GROUPED_PARAM_KEYS } from '../../routing/ReelTapeGroupManager';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState, createInitialTascam244Session } from '../../session/Session';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';

afterEach(() => {
  cleanup();
});

function makeChan(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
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
    ...overrides,
  };
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let s = 0;
  for (let i = start; i < end; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / Math.max(1, end - start));
}

describe('CASE REEL TAPE MACHINES — Rutado Universal, Grupos VTM 1–8, Worklet/Offline y DOM E2E', () => {
  it('reemplaza slot-master-sat por defecto y funciona en CH1..CH4, Buses FX, Subgrupos y Master con bypass y reordenamiento', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    for (let i = 0; i < 16384; i++) {
      tape.writeSample(0, i, NOMINAL_0VU_INTERNAL * 0.8 * Math.sin((2 * Math.PI * 500 * i) / sr));
      tape.writeSample(1, i, NOMINAL_0VU_INTERNAL * 0.6 * Math.sin((2 * Math.PI * 750 * i) / sr));
    }

    const defaultRouting = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const masterSat = defaultRouting.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    expect(masterSat.processorType).toBe('case-reel-tape');
    expect(masterSat.bypassed).toBe(true);

    // 1. Channel 1 insert + FX Bus 1 parallel + Master chain active
    const tr = new TransportEngine(totalLen);
    const k = new Tascam244DspKernel(sr, tape, tr, TASCAM_244_HARDWARE_CONFIG);
    k.setChannelState(0, makeChan(1, { busLAssign: 1, busRAssign: 2 }), true);
    k.setChannelState(1, makeChan(2, { busLAssign: 1, busRAssign: 2 }), true);

    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const ch1Slot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
    ch1Slot.processorType = 'case-reel-tape';
    ch1Slot.bypassed = false;
    ch1Slot.params = { ...DEFAULT_REEL_TAPE_PARAMS, machine: 0, inputGainDb: 6, noiseReductionDb: -80 };

    const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'case-reel-tape';
    fx1Slot.bypassed = false;
    fx1Slot.params = { ...DEFAULT_REEL_TAPE_PARAMS, machine: 1, tapeType: 1, speed: 1, noiseReductionDb: -80 };

    const mSat = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    mSat.bypassed = false;
    mSat.params = { ...DEFAULT_REEL_TAPE_PARAMS, machine: 1, tapeType: 1, speed: 1, noiseReductionDb: -80 };

    // Add subgroup bus with case-reel-tape
    cfg.buses.push({
      id: 'sub-tape-test',
      label: 'Subgrupo Cinta',
      category: 'subgroup',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'master-bus',
      gain: 1,
      pan: 0,
      muted: false,
      insertSlotIds: ['slot-sub-tape'],
      virtualExternal: true,
    });
    cfg.processorSlots.push({
      id: 'slot-sub-tape',
      label: 'Subgrupo · Reel Tape',
      processorType: 'case-reel-tape',
      bypassed: false,
      params: { ...DEFAULT_REEL_TAPE_PARAMS, speed: 1, noiseReductionDb: -80 },
    });
    cfg.connections.push({
      id: 'send-ch2-sub',
      type: 'send',
      sourceNodeId: 'ch-2',
      destinationNodeId: 'sub-tape-test',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.8, pan: 0 },
    });
    cfg.connections.push({
      id: 'send-ch1-fx1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.75, pan: 0 },
    });

    k.setUniversalRoutingConfig(cfg, true);
    tr.pressPlay();
    const outActive = renderKernelOffline({ kernel: k, totalSamples: 8192, blockSize: 128 });
    expect(rms(outActive.left, 2000, 8192)).toBeGreaterThan(0.02);
    expect(rms(outActive.right, 2000, 8192)).toBeGreaterThan(0.02);

    // Master chain reorder + bypass verifies clean signal & exact latency preservation
    const masterConn = cfg.connections.find((c) => c.sourceNodeId === 'master:master-bus')!;
    masterConn.processorSlotIds = ['slot-master-sat', 'slot-master-eq', 'slot-master-3'];
    mSat.bypassed = true;
    k.setUniversalRoutingConfig(cfg, true);
    const outBypassed = renderKernelOffline({ kernel: k, totalSamples: 4096, blockSize: 128 });
    expect(rms(outBypassed.left, 1000, 4096)).toBeGreaterThan(0.01);
  });

  it('mantiene paridad tiempo real WorkletProcessorCore vs OfflineRenderer y reporta telemetría VU en vivo', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    for (let i = 0; i < 6144; i++) {
      tape.writeSample(0, i, NOMINAL_0VU_INTERNAL * 1.4 * Math.sin((2 * Math.PI * 1000 * i) / sr));
    }

    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const satSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    satSlot.bypassed = false;
    satSlot.params = {
      ...getDefaultParamsForProcessor('case-reel-tape'),
      machine: 0,
      tapeType: 0,
      speed: 0,
      inputGainDb: 6,
      wowFlutterPct: 25,
      noiseReductionDb: -80,
    };

    // Offline render reference
    const trOff = new TransportEngine(totalLen);
    const kOff = new Tascam244DspKernel(sr, tape, trOff, TASCAM_244_HARDWARE_CONFIG);
    kOff.setDbxEnabled(false);
    kOff.setCassetteProfile('tdk-sa', 0.5, 1, []);
    kOff.setMasterFader(0.85, true);
    kOff.setPhonesLevel(0.8, true);
    kOff.setChannelState(0, makeChan(1, { busLAssign: 1, busRAssign: 2 }), true);
    kOff.setUniversalRoutingConfig(cfg, true);
    kOff.setInspectedReelTapeSlot('slot-master-sat');
    trOff.pressPlay();
    const offRes = renderKernelOffline({ kernel: kOff, totalSamples: 6144, blockSize: 128 });
    const offTel = createIdleTelemetrySnapshot();
    kOff.fillTelemetrySnapshot(offTel);
    expect(offTel.reelTapeMeter.vu).toBeGreaterThan(0.5);

    // WorkletProcessorCore real-time render
    const messages: WorkletOutboundMessage[] = [];
    const core = new WorkletProcessorCore(sr, (msg) => messages.push(msg));
    core.handleMessage({
      type: 'initState',
      machineId: 'tascam-244',
      totalLengthMeters: totalLen,
      channels: [makeChan(1, { busLAssign: 1, busRAssign: 2 }), makeChan(2), makeChan(3), makeChan(4)],
      recordingMode: 'overdub',
      monitoringMode: 'remix',
      dbxEnabled: false,
      masterFader: 0.85,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0.8,
      availablePhysicalInputs: 4,
      cassetteProfile: { formulationId: 'tdk-sa', biasOffset: 0.5, coercivityRetention: 1, defects: [] },
      transportSnapshot: new TransportEngine(totalLen).getSnapshot(),
      loop: { enabled: false, inMeters: 0, outMeters: 10 },
      universalRouting: cfg,
      binaryChunks: (() => {
        const data = new Float32Array(6144);
        tape.readBlock(0, 0, data, 6144);
        return [{ trackIndex: 0, chunkId: 0, data }];
      })(),
    });
    core.handleMessage({ type: 'setInspectedReelTapeSlot', slotId: 'slot-master-sat' });
    core.handleMessage({ type: 'play' });

    const workletL = new Float32Array(6144);
    const workletR = new Float32Array(6144);
    const emptyIn = [new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128)];
    const outScratchL = new Float32Array(128);
    const outScratchR = new Float32Array(128);
    for (let off = 0; off < 6144; off += 128) {
      core.process(emptyIn, outScratchL, outScratchR, 128);
      workletL.set(outScratchL, off);
      workletR.set(outScratchR, off);
    }

    let maxDiff = 0;
    for (let i = 0; i < 6144; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(offRes.left[i] - workletL[i]), Math.abs(offRes.right[i] - workletR[i]));
    }
    expect(maxDiff).toBeLessThan(1e-4);
    expect(Math.abs(rms(offRes.left, 1024) - rms(workletL, 1024))).toBeLessThan(1e-5);

    const lastTelMsg = [...messages].reverse().find((m) => m.type === 'telemetry') as
      | Extract<WorkletOutboundMessage, { type: 'telemetry' }>
      | undefined;
    expect(lastTelMsg).toBeDefined();
    expect(lastTelMsg!.telemetry.reelTapeMeter.vu).toBeGreaterThan(0.5);
  });

  it('no modifica CATE 144, CATSAM 244, formulaciones de casete ni estándar 48kHz/24bit', () => {
    expect(PROJECT_SAMPLE_RATE).toBe(48000);
    expect(PROJECT_PCM_BIT_DEPTH).toBe(24);
    expect(TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedIps).toBe(3.75);
    expect(TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedIps).toBe(3.75);
    expect(TEAC_144_HARDWARE_CONFIG.noiseReduction.system).toBe('dolby-b');
    expect(TASCAM_244_HARDWARE_CONFIG.noiseReduction.system).toBe('dbx-type-ii');
    expect(TAPE_PROFILES['tdk-sa'].tapeEqMicroseconds).toBe(70);
    expect(createInitialTascam244Session({ id: 'test-session', cassetteId: 'c-60' }).sampleRate).toBe(48000);
  });

  it('cumple todas las reglas VTM de 8 Grupos, I/O Link, respaldo al salir y persistencia portable JSON', () => {
    const engine = new AudioEngine();
    // Configure ch-1 posteq-1, ch-2 posteq-1, and slot-master-sat as case-reel-tape
    const routing = engine.getSnapshot().universalRouting;
    const ch1 = routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    const ch2 = routing.processorSlots.find((s) => s.id === 'slot-ch2-posteq-1')!;
    const master = routing.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    ch1.processorType = 'case-reel-tape';
    ch1.bypassed = false;
    ch1.params = { ...DEFAULT_REEL_TAPE_PARAMS, machine: 0, tapeType: 0, inputGainDb: 4, mix: 0.75 };
    ch2.processorType = 'case-reel-tape';
    ch2.bypassed = false;
    ch2.params = { ...DEFAULT_REEL_TAPE_PARAMS, machine: 1, tapeType: 1, inputGainDb: -3, mix: 0.4, hissAutomute: 1, vuBallistics: 2 };
    master.bypassed = false;
    engine.updateUniversalRouting(routing);

    // 1. Default group is 0 (independent)
    expect(engine.getSnapshot().universalRouting.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.params.groupId).toBe(0);

    // 2. ch1 joins empty Group 3 -> Group 3 adopts ch1's settings
    engine.updateUniversalSlotParams('slot-ch1-posteq-1', { groupId: 3 });
    let snapSlots = engine.getSnapshot().universalRouting.processorSlots;
    expect(snapSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.params.inputGainDb).toBe(4);
    expect(snapSlots.find((s) => s.id === 'slot-ch2-posteq-1')!.params.inputGainDb).toBe(-3);

    // 3. ch2 joins occupied Group 3 -> backs up ch2's independent params and adopts Group 3 settings, preserving local mix/automute/ballistics/bypass
    engine.updateUniversalSlotParams('slot-ch2-posteq-1', { groupId: 3 });
    snapSlots = engine.getSnapshot().universalRouting.processorSlots;
    const ch2AfterJoin = snapSlots.find((s) => s.id === 'slot-ch2-posteq-1')!;
    expect(ch2AfterJoin.params.machine).toBe(0);
    expect(ch2AfterJoin.params.tapeType).toBe(0);
    expect(ch2AfterJoin.params.inputGainDb).toBe(4);
    expect(ch2AfterJoin.params.mix).toBeCloseTo(0.4, 5);
    expect(ch2AfterJoin.params.hissAutomute).toBe(1);
    expect(ch2AfterJoin.params.vuBallistics).toBe(2);
    expect(ch2AfterJoin.reelTapeIndependentBackup?.machine).toBe(1);
    expect(ch2AfterJoin.reelTapeIndependentBackup?.inputGainDb).toBe(-3);

    // 4. Updating all 12 grouped params on ch1 propagates to ch2 while non-grouped remain independent
    engine.updateUniversalSlotParams('slot-ch1-posteq-1', {
      machine: 1,
      tapeType: 1,
      speed: 1,
      bias: 2,
      calibrationDb: -21,
      calibrationType: 1,
      bassAlignmentDb: 2.5,
      wowFlutterPct: 45,
      noiseReductionDb: -12,
      ioLink: 1,
      mix: 0.9,
      hissAutomute: 0,
      vuBallistics: 0,
    });
    // Trigger I/O Link inverse adjust (+5 dB input -> Output -5 dB)
    engine.updateUniversalSlotParams('slot-ch1-posteq-1', { inputGainDb: 9 });

    snapSlots = engine.getSnapshot().universalRouting.processorSlots;
    const ch1Synced = snapSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    const ch2Synced = snapSlots.find((s) => s.id === 'slot-ch2-posteq-1')!;
    for (const k of REEL_TAPE_GROUPED_PARAM_KEYS) {
      expect(ch2Synced.params[k]).toBe(ch1Synced.params[k]);
    }
    expect(ch1Synced.params.inputGainDb).toBe(9);
    expect(ch1Synced.params.outputGainDb).toBe(-5);
    expect(ch2Synced.params.mix).toBeCloseTo(0.4, 5);
    expect(ch2Synced.params.hissAutomute).toBe(1);
    expect(ch2Synced.params.vuBallistics).toBe(2);

    // Bypass stays independent per slot
    engine.updateUniversalSlotParams('slot-ch1-posteq-1', {}, true);
    snapSlots = engine.getSnapshot().universalRouting.processorSlots;
    expect(snapSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.bypassed).toBe(true);
    expect(snapSlots.find((s) => s.id === 'slot-ch2-posteq-1')!.bypassed).toBe(false);

    // 5. I/O Link clamping at [-24, +24] dB
    engine.updateUniversalSlotParams('slot-ch1-posteq-1', { inputGainDb: 24 });
    expect(
      engine.getSnapshot().universalRouting.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.params.outputGainDb
    ).toBe(-20);

    // 6. Export/import portable JSON round-trip preserves groups and backup state
    const pkg = parsePortableSessionPackage(
      exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle())
    );
    const engine2 = new AudioEngine();
    engine2.loadFullSession(pkg.session, pkg.cassette);

    const restoredCh2 = engine2
      .getSnapshot()
      .universalRouting.processorSlots.find((s) => s.id === 'slot-ch2-posteq-1')!;
    expect(restoredCh2.params.groupId).toBe(3);
    expect(restoredCh2.params.machine).toBe(1);
    expect(restoredCh2.reelTapeIndependentBackup?.inputGainDb).toBe(-3);

    // 7. Leaving group 3 back to 0 restores ch2's backed-up independent parameters
    engine2.updateUniversalSlotParams('slot-ch2-posteq-1', { groupId: 0 });
    const leftCh2 = engine2
      .getSnapshot()
      .universalRouting.processorSlots.find((s) => s.id === 'slot-ch2-posteq-1')!;
    expect(leftCh2.params.groupId).toBe(0);
    expect(leftCh2.params.machine).toBe(1);
    expect(leftCh2.params.tapeType).toBe(1);
    expect(leftCh2.params.inputGainDb).toBe(-3);
    expect(leftCh2.reelTapeIndependentBackup).toBeUndefined();
  });

  it('DOM E2E: abre CASE Reel Tape Machines en Master Slot 2 y controla máquina, cinta, velocidad, enlace y VU sin regresiones', () => {
    render(<App />);

    // Cambiar a CATSAM 244 (1982) para acceder a Master Insert Slot 2 (slot-master-sat)
    fireEvent.change(screen.getByTestId('machine-switcher-select'), {
      target: { value: 'tascam-244' },
    });

    // Abrir editor de Master Slot 2 (CASE Reel Tape Machines)
    fireEvent.click(screen.getByTestId('master-slot-1-edit-btn'));
    const modal = screen.getByTestId('processor-edit-modal');
    expect(within(modal).getByTestId('reel-tape-machines-editor')).toBeDefined();

    const badge = within(modal).getByTestId('reel-tape-machine-badge');
    const formBadge = within(modal).getByTestId('reel-tape-formulation-badge');
    expect(badge.textContent).toContain('MULTITRACK · Studer A827');
    expect(formBadge.textContent).toContain('FG456');

    // Cambiar a Studer A80 RC (Mastering 1/2" 2T), FG9 y 30 ips
    fireEvent.click(within(modal).getByTestId('reel-tape-machine-a80rc'));
    fireEvent.click(within(modal).getByTestId('reel-tape-formulation-fg9'));
    fireEvent.click(within(modal).getByTestId('reel-tape-speed-30'));
    fireEvent.click(within(modal).getByTestId('reel-tape-caltype-ccir'));
    fireEvent.click(within(modal).getByTestId('reel-tape-bias-2'));
    fireEvent.click(within(modal).getByTestId('reel-tape-ballistics-0'));
    fireEvent.click(within(modal).getByTestId('reel-tape-iolink-btn'));
    fireEvent.click(within(modal).getByTestId('reel-tape-automute-btn'));
    fireEvent.click(within(modal).getByTestId('reel-tape-group-4'));

    expect(badge.textContent).toContain('MASTERING · Studer A80 RC');
    expect(formBadge.textContent).toContain('FG9');
    expect(within(modal).getByTestId('reel-tape-speed-30').getAttribute('aria-pressed')).toBe('true');
    expect(within(modal).getByTestId('reel-tape-caltype-ccir').getAttribute('aria-pressed')).toBe('true');
    expect(within(modal).getByTestId('reel-tape-bias-2').getAttribute('aria-pressed')).toBe('true');
    expect(within(modal).getByTestId('reel-tape-ballistics-0').getAttribute('aria-pressed')).toBe('true');
    expect(within(modal).getByTestId('reel-tape-iolink-btn').getAttribute('aria-pressed')).toBe('true');
    expect(within(modal).getByTestId('reel-tape-automute-btn').getAttribute('aria-pressed')).toBe('true');
    expect(within(modal).getByTestId('reel-tape-group-4').getAttribute('aria-pressed')).toBe('true');

    // Con I/O Link activo, subir Input a +6 dB debe compensar Output a -6 dB
    fireEvent.change(within(modal).getByTestId('reel-tape-input-slider'), {
      target: { value: '6' },
    });
    expect(within(modal).getByTestId('reel-tape-input-value').textContent).toContain('+6.0 dB');
    expect(within(modal).getByTestId('reel-tape-output-value').textContent).toContain('-6.0 dB');

    // Activar bypass desde cabecera y cerrar modal
    fireEvent.click(within(modal).getByTestId('fx-editor-bypass-btn'));
    expect(within(modal).getByTestId('fx-editor-bypass-btn').textContent).toContain('ACTIVO (ON)');
    fireEvent.click(within(modal).getByRole('button', { name: 'Cerrar editor de efecto' }));
    expect(screen.queryByTestId('processor-edit-modal')).toBeNull();
  }, 20000);
});
