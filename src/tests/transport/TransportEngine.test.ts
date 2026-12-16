import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMeters } from '../../cassette/CassetteFormat';
import { nominalSecondsToMeters } from '../../cassette/TapePosition';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createInitialSessionForMachine } from '../../session/Session';

function stepForSeconds(engine: TransportEngine, seconds: number, dt = 0.01) {
  const steps = Math.round(seconds / dt);
  let last = engine.step(0);
  for (let i = 0; i < steps; i++) {
    last = engine.step(dt);
  }
  return last;
}

describe('TransportEngine (TASCAM 244 13-state mechanical FSM)', () => {
  it('transitions STOP -> PLAY immediately at full speed without startup velocity ramp and integrates 3-3/4 ips velocity', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    expect(engine.getSnapshot().state).toBe('STOP');
    engine.pressPlay();
    const immediateSnap = engine.getSnapshot();
    expect(immediateSnap.state).toBe('PLAY');
    expect(immediateSnap.headEngagement).toBe(1);
    expect(immediateSnap.linearVelocityMetersPerSec).toBeCloseTo(0.09525, 5);

    const firstStep = engine.step(0.01);
    expect(firstStep.snapshot.state).toBe('PLAY');
    expect(firstStep.snapshot.linearVelocityMetersPerSec).toBeCloseTo(0.09525, 3);

    // Integrate 10 seconds at nominal 3-3/4 ips (0.9525 m)
    const posBefore = engine.getSnapshot().positionMeters;
    stepForSeconds(engine, 10.0);
    const posAfter = engine.getSnapshot().positionMeters;
    expect(posAfter - posBefore).toBeCloseTo(0.9525, 2);

    // STOP halts directly without DECELERATING/BRAKING pitch-drop ramp
    engine.pressStop();
    const stoppedSnap = engine.getSnapshot();
    expect(stoppedSnap.state).toBe('STOP');
    expect(stoppedSnap.linearVelocityMetersPerSec).toBe(0);
    expect(stoppedSnap.headEngagement).toBe(0);
  });

  it('modifies physical velocity continuously with Pitch ±15%', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    engine.setPitch(0.15);
    engine.pressPlay();
    stepForSeconds(engine, 0.05);
    expect(engine.getSnapshot().linearVelocityMetersPerSec).toBeCloseTo(0.09525 * 1.15, 3);

    engine.setPitch(-0.15);
    stepForSeconds(engine, 0.05);
    expect(engine.getSnapshot().linearVelocityMetersPerSec).toBeCloseTo(0.09525 * 0.85, 3);
  });

  it('accelerates during FF/REW, changes reel angular velocity, and physically seeks on ZERO RETURN', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    engine.pressFastForward();
    expect(engine.getSnapshot().state).toBe('FAST_FORWARD');
    const early = stepForSeconds(engine, 0.2);
    const fast = stepForSeconds(engine, 2.0);
    expect(fast.snapshot.linearVelocityMetersPerSec).toBeGreaterThan(early.snapshot.linearVelocityMetersPerSec);
    expect(fast.reelGeometry.takeUpRadiusMeters).toBeGreaterThan(early.reelGeometry.takeUpRadiusMeters);
    expect(fast.reelGeometry.takeUpAngularVelocityRadPerSec).not.toBe(
      fast.reelGeometry.supplyAngularVelocityRadPerSec
    );

    // Mark zero reference at ~0 m, wind forward, then ZERO RETURN actively rewinds and stops at zero
    const currentPos = fast.snapshot.positionMeters;
    expect(currentPos).toBeGreaterThan(0.5);
    engine.pressZeroReturn();
    expect(engine.getSnapshot().state).toBe('ZERO_RETURN');

    stepForSeconds(engine, 5.0);
    expect(engine.getSnapshot().state).toBe('STOP');
    expect(engine.getSnapshot().positionMeters).toBeCloseTo(0, 2);
  });

  it('supports RECORD_READY, RECORD_PAUSE, PAUSE, and seamless punch-in/out', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    engine.pressRecordReady();
    expect(engine.getSnapshot().state).toBe('RECORD_READY');
    stepForSeconds(engine, 0.2);
    expect(engine.getSnapshot().headEngagement).toBeCloseTo(0.55, 2);

    engine.pressPlay();
    expect(engine.getSnapshot().state).toBe('RECORD');

    engine.pressPause();
    expect(engine.getSnapshot().state).toBe('RECORD_PAUSE');
    expect(engine.getSnapshot().linearVelocityMetersPerSec).toBe(0);

    engine.pressPause();
    expect(engine.getSnapshot().state).toBe('RECORD');

    engine.punchOutToPlay();
    expect(engine.getSnapshot().state).toBe('PLAY');

    engine.pressStop();
    expect(engine.getSnapshot().state).toBe('STOP');
    expect(engine.getSnapshot().linearVelocityMetersPerSec).toBe(0);
  });

  it.each([
    { machineId: 'teac-144' as const, cfg: TEAC_144_HARDWARE_CONFIG },
    { machineId: 'tascam-244' as const, cfg: TASCAM_244_HARDWARE_CONFIG },
  ])(
    'ETAPA C: $machineId reproduce desde el primer bloque sin rampa de pitch y detiene en STOP sin desaceleración artificial',
    ({ machineId, cfg }) => {
      const sr = PROJECT_SAMPLE_RATE;
      const lengthMeters = getCassettePhysicalLengthMeters('C-60');
      const nominalSpeed = cfg.transport.nominalSpeedCmPerSec.value / 100;
      const tape = new SparseTapeMedium(lengthMeters, nominalSpeed, sr);

      // Write a clean 440 Hz tone on track 1 from 0s..2s
      const twoSecSamples = sr * 2;
      const tone = new Float32Array(twoSecSamples);
      for (let i = 0; i < twoSecSamples; i++) {
        tone[i] = 0.08 * Math.sin((2 * Math.PI * 440 * i) / sr);
      }
      tape.writeBlock(0, 0, tone, twoSecSamples);

      const transport = new TransportEngine(lengthMeters, cfg.transport, undefined, {
        hasZeroReturn: cfg.controls.hasZeroReturn,
      });
      const kernel = new Tascam244DspKernel(sr, tape, transport, cfg);
      const baseSess = createInitialSessionForMachine({
        id: `etapa-c-${machineId}`,
        cassetteId: `cas-${machineId}`,
        machineId,
      });
      kernel.setMasterFader(0.7, true);
      kernel.setChannelState(
        0,
        {
          ...baseSess.mixer.channels[0],
          inputSelect: 'tape',
          fader: 0.7,
        },
        true
      );
      for (let ch = 1; ch < 4; ch++) {
        kernel.setChannelState(
          ch,
          {
            ...baseSess.mixer.channels[ch],
            inputSelect: 'off',
            fader: 0,
          },
          true
        );
      }

      const blockSize = 128;
      const zeroIn: [Float32Array, Float32Array, Float32Array, Float32Array] = [
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
      ];
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const trackOuts: [Float32Array, Float32Array, Float32Array, Float32Array] = [
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
      ];

      // 1) Immediate PLAY: very first blocks must never transition through STARTING/SETTLING or ramp velocity up from 0
      transport.pressPlay();
      expect(transport.getSnapshot().state).toBe('PLAY');

      // Settle only the tiny playback head/IIR filter (skip 2 blocks, compare block 3..10 vs later steady blocks 50..57)
      let firstPlayRms = 0;
      let steadyPlayRms = 0;
      const velocitiesOnFirstSecond: number[] = [];
      for (let b = 0; b < 80; b++) {
        kernel.processBlock({
          blockSize,
          inputs: zeroIn,
          outputs: [outL, outR],
          trackOutputs: trackOuts,
        });
        const snap = transport.getSnapshot();
        expect(snap.state).toBe('PLAY');
        expect(snap.headEngagement).toBe(1);
        velocitiesOnFirstSecond.push(snap.linearVelocityMetersPerSec);

        if (b >= 4 && b < 12) {
          for (let i = 0; i < blockSize; i++) firstPlayRms += outL[i] * outL[i];
        }
        if (b >= 50 && b < 58) {
          for (let i = 0; i < blockSize; i++) steadyPlayRms += outL[i] * outL[i];
        }
      }
      firstPlayRms = Math.sqrt(firstPlayRms / (8 * blockSize));
      steadyPlayRms = Math.sqrt(steadyPlayRms / (8 * blockSize));
      expect(firstPlayRms).toBeGreaterThan(0.01);
      // Amplitude at start matches steady playback (no fade-in ramp from unengaged head)
      expect(firstPlayRms / steadyPlayRms).toBeGreaterThan(0.85);
      // Every sample block velocity stays within wow/flutter tolerance of nominal speed (no 0 -> nominal ramp)
      for (const v of velocitiesOnFirstSecond) {
        expect(Math.abs(v - nominalSpeed) / nominalSpeed).toBeLessThan(0.01);
      }

      // 2) Pitch +10% applies immediately without starting ramp
      transport.setPitch(0.1);
      const posBeforePitch = transport.getPositionMeters();
      for (let b = 0; b < 40; b++) {
        kernel.processBlock({
          blockSize,
          inputs: zeroIn,
          outputs: [outL, outR],
          trackOutputs: trackOuts,
        });
      }
      const expectedDist = nominalSpeed * 1.1 * ((40 * blockSize) / sr);
      expect(transport.getPositionMeters() - posBeforePitch).toBeCloseTo(expectedDist, 4);

      // 3) STOP halts immediately cleanly without DECELERATING/BRAKING slowdown pitch-drop
      transport.pressStop();
      expect(transport.getSnapshot().state).toBe('STOP');
      expect(transport.getSnapshot().linearVelocityMetersPerSec).toBe(0);
      expect(transport.getSnapshot().headEngagement).toBe(0);

      const posAtStop = transport.getPositionMeters();
      // Process several blocks in STOP (let any IIR ring tail drain for 2ms, then check complete silence & zero tape advance)
      for (let b = 0; b < 10; b++) {
        kernel.processBlock({
          blockSize,
          inputs: zeroIn,
          outputs: [outL, outR],
          trackOutputs: trackOuts,
        });
        expect(transport.getSnapshot().state).toBe('STOP');
        expect(transport.getSnapshot().linearVelocityMetersPerSec).toBe(0);
        expect(transport.getPositionMeters()).toBe(posAtStop);
      }
      let stopTailPeak = 0;
      for (let i = 0; i < blockSize; i++) {
        stopTailPeak = Math.max(stopTailPeak, Math.abs(outL[i]), Math.abs(trackOuts[0][i]));
      }
      expect(stopTailPeak).toBeLessThan(1e-4);

      // Verify loop wrap never enters STARTING or drops velocity
      transport.setPitch(0);
      transport.setLoopConfig(
        true,
        nominalSecondsToMeters(0.2, nominalSpeed),
        nominalSecondsToMeters(0.4, nominalSpeed)
      );
      transport.seekToMeters(nominalSecondsToMeters(0.38, nominalSpeed));
      transport.pressPlay();
      for (let b = 0; b < 30; b++) {
        kernel.processBlock({
          blockSize,
          inputs: zeroIn,
          outputs: [outL, outR],
          trackOutputs: trackOuts,
        });
        expect(transport.getSnapshot().state).toBe('PLAY');
        expect(Math.abs(transport.getSnapshot().linearVelocityMetersPerSec - nominalSpeed) / nominalSpeed).toBeLessThan(0.01);
      }
    }
  );
});
