import { describe, expect, it } from 'vitest';
import {
  WorkletOutboundMessage,
  WorkletProcessorCore,
} from '../../engine/WorkletProcessorCore';
import { createInitialSessionForMachine } from '../../session/Session';
import type { SessionSampleRate } from '../../audio/AudioStandard';

function buildInitStatePayload(sampleRate: SessionSampleRate) {
  const sess = createInitialSessionForMachine({
    id: `sess-src-opt-${sampleRate}`,
    cassetteId: `cas-src-opt-${sampleRate}`,
    machineId: 'tascam-244',
    sampleRate,
  });
  const channels = sess.mixer.channels.map((ch, idx) =>
    idx === 0
      ? {
          ...ch,
          inputSelect: 'mic-line' as const,
          trimDb: 0,
          fader: 0.78,
          pan: 0,
          busLAssign: 1 as const,
          busRAssign: 2 as const,
          recArmed: false,
        }
      : ch
  );

  return {
    type: 'initState' as const,
    machineId: 'tascam-244' as const,
    sampleRate,
    totalLengthMeters: 85.725,
    channels,
    recordingMode: 'sync' as const,
    monitoringMode: 'remix' as const,
    dbxEnabled: false,
    masterFader: 0.85,
    auxReturnGain: 0,
    auxLoopback: false,
    phonesLevel: 0.65,
    availablePhysicalInputs: 4,
    cassetteProfile: {
      formulationId: 'tdk-sa' as const,
      biasOffset: 0.5,
      coercivityRetention: 1,
      defects: [],
    },
    transportSnapshot: sess.transport,
    universalRouting: sess.universalRouting!,
  };
}

function goertzelMag(samples: Float32Array, sampleRate: number, targetFreq: number): number {
  const n = samples.length;
  if (n === 0) return 0;
  const omega = (2 * Math.PI * targetFreq) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  for (let i = 0; i < n; i++) {
    const q0 = coeff * q1 - q2 + samples[i];
    q2 = q1;
    q1 = q0;
  }
  const magSq = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
  return (2 * Math.sqrt(Math.max(0, magSq))) / n;
}

describe('Optimización 08 — Eliminación de resampling y buffers innecesarios en WorkletProcessorCore', () => {
  it('1. Ruta directa cuando deviceSampleRate coincide con projectSampleRate (48 kHz y 44,1 kHz): cero resamplers ni ring buffers reservados', () => {
    for (const rate of [48000, 44100] as const) {
      const outbound: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(rate, (m) => outbound.push(m), 85.725, 'tascam-244', {
        projectSampleRate: rate,
      });

      expect(core.isIdentitySampleRate()).toBe(true);
      expect(core.hasAllocatedSrcBuffers()).toBe(false);
      expect(outbound[0]).toMatchObject({
        type: 'ready',
        deviceSampleRate: rate,
        projectSampleRate: rate,
        srcActive: false,
      });

      const priv = core as unknown as Record<string, unknown>;
      expect(priv.inResamplers).toBeNull();
      expect(priv.outResamplerL).toBeNull();
      expect(priv.outResamplerR).toBeNull();
      expect(priv.inQueue).toBeNull();
      expect(priv.inRingReadIdx).toBeNull();
      expect(priv.inRingCount).toBeNull();
      expect(priv.resampIn).toBeNull();
      expect(priv.kernelOutL).toBeNull();
      expect(priv.kernelOutR).toBeNull();
      expect(priv.resampBlockCtx).toBeNull();

      core.handleMessage(buildInitStatePayload(rate));
      expect(core.isIdentitySampleRate()).toBe(true);
      expect(core.hasAllocatedSrcBuffers()).toBe(false);

      // Process standard 128-sample blocks with a 1 kHz sine and also trigger scratch growth (> 8192)
      const blockSize = 128;
      const totalBlocks = 40;
      const in0 = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const tailCollected = new Float32Array(blockSize * 20);
      let cursor = 0;

      for (let b = 0; b < totalBlocks; b++) {
        for (let i = 0; i < blockSize; i++) {
          in0[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * cursor) / rate);
          cursor++;
        }
        core.process([in0], outL, outR, blockSize);
        if (b >= 20) {
          tailCollected.set(outL, (b - 20) * blockSize);
        }
      }

      // Growth block (> INITIAL_SCRATCH_CAP = 8192) in identity mode must NOT allocate SRC buffers
      const bigBlock = 9000;
      const bigIn = new Float32Array(bigBlock);
      const bigOutL = new Float32Array(bigBlock);
      const bigOutR = new Float32Array(bigBlock);
      core.process([bigIn], bigOutL, bigOutR, bigBlock);

      expect(core.hasAllocatedSrcBuffers()).toBe(false);
      expect(core.getSrcConversionStats()).toEqual({
        inputSrcConversions: 0,
        outputSrcConversions: 0,
      });
      expect(goertzelMag(tailCollected, rate, 1000)).toBeGreaterThan(0.05);
      for (let i = 0; i < bigBlock; i++) {
        expect(Number.isFinite(bigOutL[i])).toBe(true);
        expect(Number.isFinite(bigOutR[i])).toBe(true);
      }

      core.handleMessage({ type: 'dispose' });
      expect(core.hasAllocatedSrcBuffers()).toBe(false);
    }
  });

  it('2. Conserva íntegramente el resampling cuando las frecuencias difieren (48 kHz <-> 44,1 kHz)', () => {
    const cases: Array<{ deviceRate: number; projectRate: SessionSampleRate }> = [
      { deviceRate: 48000, projectRate: 44100 },
      { deviceRate: 44100, projectRate: 48000 },
    ];

    for (const { deviceRate, projectRate } of cases) {
      const outbound: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(
        deviceRate,
        (m) => outbound.push(m),
        85.725,
        'tascam-244',
        { projectSampleRate: projectRate }
      );

      expect(core.isIdentitySampleRate()).toBe(false);
      expect(core.hasAllocatedSrcBuffers()).toBe(true);
      expect(outbound[0]).toMatchObject({
        type: 'ready',
        deviceSampleRate: deviceRate,
        projectSampleRate: projectRate,
        srcActive: true,
      });

      core.handleMessage(buildInitStatePayload(projectRate));

      const blockSize = 128;
      const totalBlocks = 80;
      const in0 = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const tail = new Float32Array(blockSize * 40);
      let cursor = 0;

      for (let b = 0; b < totalBlocks; b++) {
        for (let i = 0; i < blockSize; i++) {
          in0[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * cursor) / deviceRate);
          cursor++;
        }
        core.process([in0], outL, outR, blockSize);
        if (b >= 40) {
          tail.set(outL, (b - 40) * blockSize);
        }
      }

      const stats = core.getSrcConversionStats();
      expect(stats.inputSrcConversions).toBeGreaterThan(0);
      expect(stats.outputSrcConversions).toBeGreaterThan(0);
      // 1000 Hz preserved without pitch shift at deviceRate
      expect(goertzelMag(tail, deviceRate, 1000)).toBeGreaterThan(0.04);
      const wrongPitch = Math.round(1000 * (deviceRate / projectRate));
      expect(goertzelMag(tail, deviceRate, wrongPitch)).toBeLessThan(0.01);

      core.handleMessage({ type: 'dispose' });
      expect(core.hasAllocatedSrcBuffers()).toBe(false);
    }
  });

  it('3. Cambio de frecuencia durante la sesión (44,1 kHz <-> 48 kHz) reserva y libera buffers sin referencias obsoletas', () => {
    // Device at 48 kHz: start identity (48k -> 48k), switch to 44.1k (allocate SRC), return to 48k (release SRC)
    const outbound: WorkletOutboundMessage[] = [];
    const core = new WorkletProcessorCore(48000, (m) => outbound.push(m), 85.725, 'tascam-244', {
      projectSampleRate: 48000,
    });
    expect(core.hasAllocatedSrcBuffers()).toBe(false);

    const blockSize = 128;
    const in0 = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // Step A: switch to 44.1 kHz mid-session
    core.handleMessage(buildInitStatePayload(44100));
    expect(core.isIdentitySampleRate()).toBe(false);
    expect(core.hasAllocatedSrcBuffers()).toBe(true);
    const ready44 = outbound.filter((m) => m.type === 'ready').pop();
    expect(ready44).toMatchObject({
      type: 'ready',
      deviceSampleRate: 48000,
      projectSampleRate: 44100,
      srcActive: true,
    });

    for (let b = 0; b < 16; b++) {
      for (let i = 0; i < blockSize; i++) {
        in0[i] = 0.2 * Math.sin((2 * Math.PI * 1000 * (b * blockSize + i)) / 48000);
      }
      core.process([in0], outL, outR, blockSize);
    }
    expect(core.getSrcConversionStats().inputSrcConversions).toBeGreaterThan(0);
    expect(core.getSrcConversionStats().outputSrcConversions).toBeGreaterThan(0);

    // Step B: switch back to 48 kHz -> must release all SRC buffers and reset stats cleanly
    core.handleMessage(buildInitStatePayload(48000));
    expect(core.isIdentitySampleRate()).toBe(true);
    expect(core.hasAllocatedSrcBuffers()).toBe(false);
    expect(core.getSrcConversionStats()).toEqual({
      inputSrcConversions: 0,
      outputSrcConversions: 0,
    });

    const ready48 = outbound.filter((m) => m.type === 'ready').pop();
    expect(ready48).toMatchObject({
      type: 'ready',
      deviceSampleRate: 48000,
      projectSampleRate: 48000,
      srcActive: false,
    });

    const priv = core as unknown as Record<string, unknown>;
    expect(priv.inResamplers).toBeNull();
    expect(priv.outResamplerL).toBeNull();
    expect(priv.outResamplerR).toBeNull();
    expect(priv.inQueue).toBeNull();
    expect(priv.resampIn).toBeNull();
    expect(priv.kernelOutL).toBeNull();
    expect(priv.kernelOutR).toBeNull();
    expect(priv.resampBlockCtx).toBeNull();

    // Verify direct identity playback/monitoring works immediately after release
    core.handleMessage({ type: 'play' });
    const postSwitchTail = new Float32Array(blockSize * 20);
    for (let b = 0; b < 30; b++) {
      for (let i = 0; i < blockSize; i++) {
        in0[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * (b * blockSize + i)) / 48000);
      }
      core.process([in0], outL, outR, blockSize);
      if (b >= 10) {
        postSwitchTail.set(outL, (b - 10) * blockSize);
      }
    }
    expect(core.hasAllocatedSrcBuffers()).toBe(false);
    expect(core.getSrcConversionStats()).toEqual({
      inputSrcConversions: 0,
      outputSrcConversions: 0,
    });
    expect(goertzelMag(postSwitchTail, 48000, 1000)).toBeGreaterThan(0.05);
    expect(core.getTransport().getSnapshot().positionMeters).toBeGreaterThan(0);

    core.handleMessage({ type: 'dispose' });
  });
});
