import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletProcessorCore, WorkletTapeChunk } from '../../engine/WorkletProcessorCore';
import { TransportEngine } from '../../engine/TransportEngine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState, createInitialSessionForMachine } from '../../session/Session';
import { CassetteBay244 } from '../../ui/cassette/CassetteBay244';
import { TransportPanel244 } from '../../ui/transport/TransportPanel244';

function buildSineTapeChunks(machineId: 'teac-144' | 'tascam-244', sr = 48000): {
  totalLengthMeters: number;
  nominalSpeed: number;
  binaryChunks: WorkletTapeChunk[];
  durationMeters: number;
} {
  const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
  const nominalSpeed = hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
  const totalLengthMeters = getCassettePhysicalLengthMetersForFormat(
    hardwareConfig.cassette.defaultLengthCode,
    hardwareConfig.cassette.defaultFormatSpec
  );
  const totalSec = 2.0;
  const samplesCount = Math.floor(sr * totalSec);
  const track0 = new Float32Array(samplesCount);
  const track1 = new Float32Array(samplesCount);
  for (let i = 0; i < samplesCount; i++) {
    track0[i] = 0.08 * Math.sin((2 * Math.PI * 220 * i) / sr);
    track1[i] = 0.08 * Math.sin((2 * Math.PI * 330 * i) / sr);
  }
  return {
    totalLengthMeters,
    nominalSpeed,
    durationMeters: totalSec * nominalSpeed,
    binaryChunks: [
      { trackIndex: 0, chunkId: 0, data: track0 },
      { trackIndex: 1, chunkId: 0, data: track1 },
    ],
  };
}

describe('ETAPA B — LOOP / Bucle de reproducción sin clics ni escritura destructiva', () => {
  it('rechaza activar LOOP sin selección válida o en cassette vacío e informa al usuario', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({
      label: 'BLANK',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    // 1. Cassette en blanco sin audio grabado
    const blankRes = engine.toggleLoop();
    expect(blankRes.ok).toBe(false);
    expect(blankRes.error).toBeTruthy();
    expect(engine.getSnapshot().loop.enabled).toBe(false);
    expect(engine.getSnapshot().loopError).toBeTruthy();

    // 2. Cassette con audio demo pero sin puntos IN/OUT definidos
    engine.resetToDemoCassette();
    const unsetRes = engine.toggleLoop();
    expect(unsetRes.ok).toBe(false);
    expect(unsetRes.error).toContain('IN y OUT');
    expect(engine.getSnapshot().loop.enabled).toBe(false);

    // 3. Puntos inválidos: IN >= OUT o fuera del material disponible
    const avail = engine.getSnapshot().availableMaterialMeters;
    expect(avail).toBeGreaterThan(0.2);

    const invertedRes = engine.setLoopPoints(0.25, 0.1);
    expect(invertedRes.ok).toBe(false);
    expect(invertedRes.error).toContain('anterior');
    expect(engine.getSnapshot().loop.enabled).toBe(false);

    const outOfBoundsRes = engine.setLoopPoints(0.05, avail + 5.0);
    expect(outOfBoundsRes.ok).toBe(false);
    expect(outOfBoundsRes.error).toContain('duración');
    expect(engine.getSnapshot().loop.enabled).toBe(false);

    const negInRes = engine.setLoopPoints(-0.1, 0.2);
    expect(negInRes.ok).toBe(false);
    expect(engine.getSnapshot().loop.enabled).toBe(false);

    engine.dispose();
  }, 30000);

  for (const machineId of ['teac-144', 'tascam-244'] as const) {
    it(`repite de forma continua y sincronizada entre IN y OUT en ${machineId} sin re-disparar STARTING ni alterar la cinta`, () => {
      const sr = 48000;
      const { machine } = resolveMachineHardwareConfig(machineId);
      const sess = createInitialSessionForMachine({
        id: `loop-dsp-${machineId}`,
        cassetteId: `cas-loop-${machineId}`,
        machineId,
      });
      const { totalLengthMeters, nominalSpeed, binaryChunks } = buildSineTapeChunks(machineId, sr);

      const snapshotsBeforeTrack0 = new Float32Array(binaryChunks[0].data);
      const snapshotsBeforeTrack1 = new Float32Array(binaryChunks[1].data);

      const statesObserved: string[] = [];
      let lastPosMeters = 0;
      const core = new WorkletProcessorCore(sr, () => {}, totalLengthMeters, machineId);
      const ch1: ChannelMixerState = {
        ...sess.mixer.channels[0],
        inputSelect: 'tape',
        fader: 0.75,
        pan: -1,
      };
      const ch2: ChannelMixerState = {
        ...sess.mixer.channels[1],
        inputSelect: 'tape',
        fader: 0.75,
        pan: 1,
      };
      const chOff: ChannelMixerState = { ...sess.mixer.channels[2], inputSelect: 'off', fader: 0 };

      const loopInMeters = 0.25 * nominalSpeed;
      const loopOutMeters = 0.65 * nominalSpeed;

      core.handleMessage({
        type: 'initState',
        machineId,
        totalLengthMeters,
        channels: [ch1, ch2, chOff, { ...chOff, id: 4 }],
        recordingMode: sess.recordingMode,
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.75,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0,
        availablePhysicalInputs: 2,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: {
          ...sess.transport,
          positionMeters: loopInMeters,
        },
        loop: {
          enabled: true,
          inMeters: loopInMeters,
          outMeters: loopOutMeters,
        },
        universalRouting: createDefaultUniversalRoutingConfig(machine.capabilities),
        preserveTape: false,
        binaryChunks,
      });

      core.handleMessage({ type: 'play' });

      const bs = 256;
      const zero = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      let wrapsCount = 0;
      let maxSampleJumpAtWrap = 0;
      let prevSampleL = 0;

      // Run ~1.6 seconds (enough to traverse 0.40s loop region multiple times)
      const totalBlocks = 300;
      let latestPos = loopInMeters;
      let latestState = 'STOP';
      const captureCore = new WorkletProcessorCore(
        sr,
        (msg) => {
          if (msg.type === 'telemetry') {
            statesObserved.push(msg.transport.state);
            if (msg.transport.positionMeters < lastPosMeters - 0.005) {
              wrapsCount += 1;
            }
            lastPosMeters = msg.transport.positionMeters;
            latestPos = msg.transport.positionMeters;
            latestState = msg.transport.state;
          }
        },
        totalLengthMeters,
        machineId
      );

      captureCore.handleMessage({
        type: 'initState',
        machineId,
        totalLengthMeters,
        channels: [ch1, ch2, chOff, { ...chOff, id: 4 }],
        recordingMode: sess.recordingMode,
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.75,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0,
        availablePhysicalInputs: 2,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: {
          ...sess.transport,
          positionMeters: loopInMeters,
        },
        loop: {
          enabled: true,
          inMeters: loopInMeters,
          outMeters: loopOutMeters,
        },
        universalRouting: createDefaultUniversalRoutingConfig(machine.capabilities),
        preserveTape: false,
        binaryChunks,
      });
      captureCore.handleMessage({ type: 'play' });

      let sumSqL = 0;
      let sumSqR = 0;
      let nSamples = 0;
      for (let b = 0; b < totalBlocks; b++) {
        captureCore.process([zero, zero, zero, zero], outL, outR, bs);
        if (b > 20) {
          for (let i = 0; i < bs; i++) {
            const diff = Math.abs(outL[i] - prevSampleL);
            if (diff > maxSampleJumpAtWrap) maxSampleJumpAtWrap = diff;
            prevSampleL = outL[i];
            sumSqL += outL[i] * outL[i];
            sumSqR += outR[i] * outR[i];
            nSamples++;
          }
        } else {
          prevSampleL = outL[bs - 1];
        }
      }

      expect(wrapsCount).toBeGreaterThanOrEqual(2);
      expect(latestPos).toBeGreaterThanOrEqual(loopInMeters - 0.002);
      expect(latestPos).toBeLessThanOrEqual(loopOutMeters + 0.002);
      expect(latestState).toBe('PLAY');
      // After initial playback engages, no wrap should re-enter STARTING
      const postPlayStates = statesObserved.slice(statesObserved.indexOf('PLAY'));
      expect(postPlayStates.length).toBeGreaterThan(5);
      expect(postPlayStates.every((st) => st === 'PLAY')).toBe(true);

      // Both track 1 (L) and track 2 (R) play continuously and click-free
      expect(Math.sqrt(sumSqL / nSamples)).toBeGreaterThan(0.03);
      expect(Math.sqrt(sumSqR / nSamples)).toBeGreaterThan(0.03);
      expect(maxSampleJumpAtWrap).toBeLessThan(0.12);

      // Modify OUT live without stopping playback, then disable LOOP and verify linear advance past OUT
      const extendedOut = 0.9 * nominalSpeed;
      captureCore.handleMessage({
        type: 'loop',
        enabled: true,
        inMeters: loopInMeters,
        outMeters: extendedOut,
      });
      for (let b = 0; b < 40; b++) {
        captureCore.process([zero, zero, zero, zero], outL, outR, bs);
      }
      expect(latestState).toBe('PLAY');

      captureCore.handleMessage({
        type: 'loop',
        enabled: false,
        inMeters: loopInMeters,
        outMeters: loopOutMeters,
      });
      for (let b = 0; b < 220; b++) {
        captureCore.process([zero, zero, zero, zero], outL, outR, bs);
      }
      expect(latestPos).toBeGreaterThan(extendedOut);

      // Sync tape back out and confirm zero modification / duplication / erasure on underlying audio
      let syncedChunks: WorkletTapeChunk[] = [];
      const syncCheckCore = new WorkletProcessorCore(
        sr,
        (msg) => {
          if (msg.type === 'tapeSync' && msg.binaryChunks) syncedChunks = msg.binaryChunks;
        },
        totalLengthMeters,
        machineId
      );
      syncCheckCore.handleMessage({
        type: 'initState',
        machineId,
        totalLengthMeters,
        channels: [ch1, ch2, chOff, { ...chOff, id: 4 }],
        recordingMode: sess.recordingMode,
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.75,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0,
        availablePhysicalInputs: 2,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: sess.transport,
        loop: { enabled: true, inMeters: loopInMeters, outMeters: loopOutMeters },
        universalRouting: createDefaultUniversalRoutingConfig(machine.capabilities),
        preserveTape: false,
        binaryChunks,
      });
      syncCheckCore.handleMessage({ type: 'play' });
      for (let b = 0; b < 80; b++) {
        syncCheckCore.process([zero, zero, zero, zero], outL, outR, bs);
      }
      syncCheckCore.handleMessage({ type: 'requestTapeSync', full: true });
      const sync0 = syncedChunks.find((c) => c.trackIndex === 0)?.data;
      const sync1 = syncedChunks.find((c) => c.trackIndex === 1)?.data;
      expect(sync0).toBeDefined();
      expect(sync1).toBeDefined();
      for (let i = 0; i < snapshotsBeforeTrack0.length; i++) {
        expect(sync0![i]).toBe(snapshotsBeforeTrack0[i]);
        expect(sync1![i]).toBe(snapshotsBeforeTrack1[i]);
      }

      core.handleMessage({ type: 'dispose' });
      captureCore.handleMessage({ type: 'dispose' });
      syncCheckCore.handleMessage({ type: 'dispose' });
    });
  }

  it('prohíbe que LOOP se active o envuelva durante grabación o arming', () => {
    const tr = new TransportEngine(85);
    tr.setLoopConfig(true, 0.2, 0.5);
    tr.seekToMeters(0.49);
    tr.pressRecord();
    for (let i = 0; i < 40; i++) tr.step(0.01);
    const snap = tr.getSnapshot();
    expect(snap.state).toBe('RECORD');
    // Must continue advancing past 0.5 instead of looping back to 0.2 during RECORD
    for (let i = 0; i < 30; i++) tr.step(0.01);
    expect(tr.getPositionMeters()).toBeGreaterThan(0.5);

    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const avail = engine.getSnapshot().availableMaterialMeters;
    expect(engine.setLoopPoints(0.05, Math.min(0.4, avail)).ok).toBe(true);
    expect(engine.setLoopEnabled(true).ok).toBe(true);
    expect(engine.getSnapshot().loop.enabled).toBe(true);

    // Entering REC READY disengages LOOP safely
    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1, inputSelect: 'mic-line', busLAssign: 1, recArmed: true });
    expect(engine.pressRecordReady().ok).toBe(true);
    expect(engine.getSnapshot().loop.enabled).toBe(false);
    expect(engine.setLoopEnabled(true).ok).toBe(false);

    engine.dispose();
  }, 30000);

  it('permite modificar IN y OUT en reproducción en vivo en AudioEngine y renderiza controles LOOP en UI', async () => {
    const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
    const mockCtx = {
      sampleRate: 48000,
      state: 'running' as AudioContextState,
      destination: makeNode(),
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => ({ ...makeNode(), channelInterpretation: 'discrete' }),
      createGain: () => ({ ...makeNode(), channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'discrete' }),
      createScriptProcessor: () => ({ ...makeNode(), onaudioprocess: null }),
    } as unknown as AudioContext;
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: () => mockCtx,
    });
    const avail = engine.getSnapshot().availableMaterialMeters;
    const inM = Math.min(0.05, avail * 0.2);
    const outM = Math.min(0.25, avail * 0.6);

    expect(engine.setLoopPoints(inM, outM).ok).toBe(true);
    expect(engine.setLoopEnabled(true).ok).toBe(true);
    await engine.play();

    // Update OUT live while playing
    const updatedOut = Math.min(avail * 0.85, outM + 0.1);
    expect(engine.setLoopOutMeters(updatedOut).ok).toBe(true);
    expect(engine.getSnapshot().loop.outMeters).toBeCloseTo(updatedOut, 5);
    expect(engine.getSnapshot().loop.enabled).toBe(true);

    // Invalid live update keeps LOOP intact & informs error
    const badLive = engine.setLoopInMeters(updatedOut + 0.1);
    expect(badLive.ok).toBe(false);
    expect(engine.getSnapshot().loopError).toBeTruthy();
    expect(engine.getSnapshot().loop.inMeters).toBeCloseTo(inM, 5);

    const snap = engine.getSnapshot();
    const transportHtml = renderToStaticMarkup(
      React.createElement(TransportPanel244, {
        transport: snap.session.transport,
        pedalArmed: snap.pedalArmed,
        recordingError: null,
        loopEnabled: snap.loop.enabled,
        loopError: snap.loopError,
        hardwareConfig: snap.hardwareConfig,
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onRecordReady: vi.fn(),
        onRecordOrPunchIn: vi.fn(),
        onToggleLoop: vi.fn(),
      })
    );
    expect(transportHtml).toContain('data-testid="transport-loop-btn"');
    expect(transportHtml).toContain('LOOP ON');

    const bayHtml = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snap.cassette,
        transport: snap.session.transport,
        reelGeometry: snap.reelGeometry,
        tracks: snap.session.tracks,
        signalActivity: snap.trackSignalActivity,
        loop: snap.loop,
        loopError: snap.loopError,
        hardwareConfig: snap.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
        onSetLoopIn: vi.fn(),
        onSetLoopOut: vi.fn(),
        onClearLoop: vi.fn(),
      })
    );
    expect(bayHtml).toContain('data-testid="timeline-set-in-btn"');
    expect(bayHtml).toContain('data-testid="timeline-set-out-btn"');
    expect(bayHtml).toContain('data-testid="timeline-loop-region"');
    expect(bayHtml).toContain('data-loop-enabled="true"');
    expect(bayHtml).toContain('data-testid="timeline-loop-in-handle"');
    expect(bayHtml).toContain('data-testid="timeline-loop-out-handle"');

    engine.dispose();
  }, 30000);
});
