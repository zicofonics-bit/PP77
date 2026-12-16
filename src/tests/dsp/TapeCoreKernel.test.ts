import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMeters, TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { ChannelMixerState } from '../../session/Session';

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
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
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
    ...overrides,
  };
}

describe('Tascam244DspKernel & OfflineRenderer (Spec 18 & 20.F)', () => {
  it('records through SYNC BUS L -> Track 1 (Preamp -> EQ -> DBX Encoder -> Tape) and plays back via Decoder', () => {
    const sampleRate = 44100;
    const totalLengthMeters = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(
      totalLengthMeters,
      TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      sampleRate
    );
    const transport = new TransportEngine(totalLengthMeters);
    const kernel = new Tascam244DspKernel(sampleRate, tape, transport);

    kernel.setRecordingMode('sync');
    kernel.setDbxEnabled(true);
    kernel.setChannelState(
      0,
      makeChannel(1, {
        inputSelect: 'mic-line',
        pan: -1, // hard Left -> feeds BUS L
        busLAssign: 1, // BUS L -> Track 1
      }),
      true
    );

    const totalSamples = Math.floor(0.8 * sampleRate);
    const ch0In = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      ch0In[i] = 0.7 * Math.sin((2 * Math.PI * 315 * i) / sampleRate);
    }
    const empty = new Float32Array(totalSamples);

    transport.pressRecord();
    renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 256,
      inputs: [ch0In, empty, empty, empty],
    });

    // Rewind to 0 via ZERO RETURN and switch Channel 1 to TAPE
    transport.pressStop();
    for (let i = 0; i < 60; i++) transport.step(0.02);
    transport.pressZeroReturn();
    for (let i = 0; i < 250; i++) transport.step(0.02);
    expect(transport.getSnapshot().state).toBe('STOP');

    kernel.resetAllDspStates();
    kernel.setChannelState(
      0,
      makeChannel(1, {
        inputSelect: 'tape',
        pan: 0,
        busLAssign: 'off',
      }),
      true
    );

    transport.pressPlay();
    const playback = renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
    });

    let rmsSq = 0;
    for (let i = Math.floor(sampleRate * 0.35); i < totalSamples; i++) {
      rmsSq += playback.left[i] * playback.left[i];
    }
    const rms = Math.sqrt(rmsSq / (totalSamples - Math.floor(sampleRate * 0.35)));
    expect(rms).toBeGreaterThan(0.06);
  });

  it('produces repeatable, click-free output across arbitrary block sizes (64, 128, 256, 512, 1024)', () => {
    const sampleRate = 44100;
    const totalLengthMeters = getCassettePhysicalLengthMeters('C-60');
    const totalSamples = 4096;

    const runWithBlockSize = (blockSize: number) => {
      const tape = new SparseTapeMedium(
        totalLengthMeters,
        TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
        sampleRate
      );
      for (let i = 0; i < sampleRate * 2; i++) {
        tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 315 * i) / sampleRate));
      }

      const transport = new TransportEngine(totalLengthMeters);
      const kernel = new Tascam244DspKernel(sampleRate, tape, transport);
      kernel.setChannelState(
        0,
        makeChannel(1, {
          inputSelect: 'tape',
          pan: -0.25,
          eqLowMidFreqHz: 300,
          eqLowMidGainDb: 3,
          eqMidHighFreqHz: 2800,
          eqMidHighGainDb: -2,
        }),
        true
      );

      transport.pressPlay();
      for (let i = 0; i < 40; i++) transport.step(0.01);

      return renderKernelOffline({ kernel, totalSamples, blockSize });
    };

    const ref = runWithBlockSize(64);
    for (const bs of [128, 256, 512, 1024]) {
      const candidate = runWithBlockSize(bs);
      let maxDiff = 0;
      for (let i = 0; i < totalSamples; i++) {
        const diff = Math.abs(ref.left[i] - candidate.left[i]);
        if (diff > maxDiff) maxDiff = diff;
      }
      expect(maxDiff).toBeLessThan(1e-6);
    }
  });
});
