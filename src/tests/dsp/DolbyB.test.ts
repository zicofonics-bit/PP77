import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassettePhysicalLengthMetersForFormat,
  TEAC_144_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import { DolbyBDecoder, DolbyBEncoder } from '../../dsp/noise-reduction/DolbyB';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState } from '../../session/Session';

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 100,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 10000,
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

function measureRms(buf: Float32Array, start: number, end: number): number {
  let acc = 0;
  for (let i = start; i < end; i++) {
    acc += buf[i] * buf[i];
  }
  return Math.sqrt(acc / Math.max(1, end - start));
}

describe('Dolby Type B NR (TEAC 144: 2 Encoders / 4 Decoders)', () => {
  it('1. Curva dependiente de nivel (banda deslizante) y preservacion de graves', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const n = 12000;

    // Quiet 6 kHz HF signal (-36 dB below 0 VU): Encoder boosts strongly (+8 to +10 dB)
    const encQuiet = new DolbyBEncoder(sr);
    const quietIn = new Float32Array(n);
    const quietOut = new Float32Array(n);
    const quietAmp = 0.015 * NOMINAL_0VU_INTERNAL;
    for (let i = 0; i < n; i++) {
      quietIn[i] = quietAmp * Math.sin((2 * Math.PI * 6000 * i) / sr);
      quietOut[i] = encQuiet.processSample(quietIn[i]);
    }
    const quietBoostDb =
      20 * Math.log10(measureRms(quietOut, 6000, n) / measureRms(quietIn, 6000, n));
    expect(quietBoostDb).toBeGreaterThan(7.0);
    expect(quietBoostDb).toBeLessThanOrEqual(10.2);

    // Hot 6 kHz HF signal (+3 dB over 0 VU): Sliding band moves high above 10 kHz -> tiny boost (< 2 dB)
    const encLoud = new DolbyBEncoder(sr);
    const loudIn = new Float32Array(n);
    const loudOut = new Float32Array(n);
    const loudAmp = 1.4 * NOMINAL_0VU_INTERNAL;
    for (let i = 0; i < n; i++) {
      loudIn[i] = loudAmp * Math.sin((2 * Math.PI * 6000 * i) / sr);
      loudOut[i] = encLoud.processSample(loudIn[i]);
    }
    const loudBoostDb =
      20 * Math.log10(measureRms(loudOut, 6000, n) / measureRms(loudIn, 6000, n));
    expect(loudBoostDb).toBeGreaterThanOrEqual(-0.1);
    expect(loudBoostDb).toBeLessThan(2.5);
    expect(encLoud.getSlidingCutoffHz()).toBeGreaterThan(encQuiet.getSlidingCutoffHz() * 3);

    // Quiet 100 Hz bass remains essentially unboosted (< 0.25 dB)
    const encBass = new DolbyBEncoder(sr);
    const bassIn = new Float32Array(n);
    const bassOut = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      bassIn[i] = quietAmp * Math.sin((2 * Math.PI * 100 * i) / sr);
      bassOut[i] = encBass.processSample(bassIn[i]);
    }
    const bassGainDb =
      20 * Math.log10(measureRms(bassOut, 6000, n) / measureRms(bassIn, 6000, n));
    expect(Math.abs(bassGainDb)).toBeLessThan(0.25);
  });

  it('2. Complementariedad Encoder <-> Decoder en barrido multi-nivel y continuidad entre bloques', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const total = 24000;
    const input = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const envMod = 0.01 + 0.99 * Math.pow(Math.sin((Math.PI * i) / total), 2);
      input[i] =
        NOMINAL_0VU_INTERNAL *
        envMod *
        (0.45 * Math.sin((2 * Math.PI * 220 * i) / sr) +
          0.35 * Math.sin((2 * Math.PI * 3500 * i) / sr) +
          0.2 * Math.sin((2 * Math.PI * 8200 * i) / sr));
    }

    const enc = new DolbyBEncoder(sr);
    const dec = new DolbyBDecoder(sr);
    let maxRoundTripErr = 0;
    for (let i = 0; i < total; i++) {
      const y = enc.processSample(input[i]);
      const xRec = dec.processSample(y);
      maxRoundTripErr = Math.max(maxRoundTripErr, Math.abs(xRec - input[i]));
    }
    expect(maxRoundTripErr).toBeLessThan(1e-5);

    // Verify block-by-block state continuity across arbitrary block sizes vs single contiguous run
    const encChunked = new DolbyBEncoder(sr);
    const decChunked = new DolbyBDecoder(sr);
    const chunkSizes = [37, 128, 256, 513, 1024];
    const encodedChunked = new Float32Array(total);
    const decodedChunked = new Float32Array(total);
    let pos = 0;
    let cIdx = 0;
    while (pos < total) {
      const sz = Math.min(chunkSizes[cIdx % chunkSizes.length], total - pos);
      for (let j = 0; j < sz; j++) {
        encodedChunked[pos + j] = encChunked.processSample(input[pos + j]);
        decodedChunked[pos + j] = decChunked.processSample(encodedChunked[pos + j]);
      }
      pos += sz;
      cIdx++;
    }
    let maxChunkErr = 0;
    for (let i = 0; i < total; i++) {
      maxChunkErr = Math.max(maxChunkErr, Math.abs(decodedChunked[i] - input[i]));
    }
    expect(maxChunkErr).toBeLessThan(1e-5);
  });

  it('3. Mejora real de relacion señal/ruido HF por el Decoder y diferencia de escucha sin decodificar', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const total = 16000;
    // Generate pseudo-random white-ish HF noise representing quiet cassette tape hiss
    let seed = 0x1234567;
    const noiseOnly = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      noiseOnly[i] = white * 0.0008; // low-level tape hiss
    }

    // High-pass @ 4 kHz simple 1-pole to measure HF hiss attenuation inside Dolby B band
    const k = Math.tan((Math.PI * 4000) / sr);
    const b0 = 1 / (1 + k);
    const p = (1 - k) / (1 + k);
    const hfRms = (buf: Float32Array) => {
      let z = 0;
      let acc = 0;
      for (let i = 0; i < buf.length; i++) {
        const y = b0 * buf[i] + z;
        z = -b0 * buf[i] + p * y;
        if (i >= 4000) acc += y * y;
      }
      return Math.sqrt(acc / (buf.length - 4000));
    };

    const dec = new DolbyBDecoder(sr);
    const decodedNoise = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      decodedNoise[i] = dec.processSample(noiseOnly[i]);
    }
    const reductionDb = 20 * Math.log10(hfRms(decodedNoise) / hfRms(noiseOnly));
    expect(reductionDb).toBeLessThan(-7.5);
  });

  it('4. Integracion TEAC 144 en TapeCoreKernel: 2 encoders en grabacion, 4 decoders en reproduccion y regresion cero del 244', () => {
    const len144 = getCassettePhysicalLengthMetersForFormat('C-60', TEAC_144_CASSETTE_FORMAT);
    const tape144 = new SparseTapeMedium(len144, TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
    const tr144 = new TransportEngine(len144, TEAC_144_HARDWARE_CONFIG.transport, TEAC_144_CASSETTE_FORMAT, {
      hasZeroReturn: false,
    });
    const kernel144 = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape144, tr144, TEAC_144_HARDWARE_CONFIG);

    expect(kernel144.isDolbyBEnabled()).toBe(true);
    expect(kernel144.isDbxEnabled()).toBe(false);
    expect(kernel144.getDolbyHardwareTopology()).toEqual({ encoderCount: 2, decoderCount: 4 });

    // Record simultaneously on Track 1 (BUS L -> Encoder 0) and Track 2 (BUS R -> Encoder 1)
    kernel144.setAvailablePhysicalInputs(2);
    kernel144.setChannelState(
      0,
      makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1, pan: -1, fader: 0.72 }),
      true
    );
    kernel144.setChannelState(
      1,
      makeChannel(2, { inputSelect: 'mic-line', busRAssign: 2, pan: 1, fader: 0.72 }),
      true
    );

    const block = 256;
    const in1 = new Float32Array(block);
    const in2 = new Float32Array(block);
    const zero = new Float32Array(block);
    const outL = new Float32Array(block);
    const outR = new Float32Array(block);

    tr144.pressRecord();
    for (let b = 0; b < 140; b++) {
      for (let i = 0; i < block; i++) {
        // Quiet 6 kHz on Ch 1, 1.2 kHz on Ch 2 -> independently encoded by the 2 Dolby B encoders
        const t = (b * block + i) / PROJECT_SAMPLE_RATE;
        in1[i] = 0.03 * Math.sin(2 * Math.PI * 6000 * t);
        in2[i] = 0.08 * Math.sin(2 * Math.PI * 1200 * t);
      }
      kernel144.processBlock({
        inputs: [in1, in2, zero, zero],
        outputs: [outL, outR],
        blockSize: block,
      });
    }
    tr144.pressStop();
    for (let b = 0; b < 30; b++) {
      kernel144.processBlock({ inputs: [zero, zero, zero, zero], outputs: [outL, outR], blockSize: block });
    }

    // Rewind to 0 and test simultaneous 4-track playback through all 4 Dolby B decoders
    const tape4Play = new SparseTapeMedium(len144, TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
    const encPre = [new DolbyBEncoder(PROJECT_SAMPLE_RATE), new DolbyBEncoder(PROJECT_SAMPLE_RATE)];
    for (let i = 0; i < 12000; i++) {
      const s0 = encPre[0].processSample(0.05 * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE));
      const s1 = encPre[1].processSample(0.05 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
      tape4Play.writeSample(0, i, s0);
      tape4Play.writeSample(1, i, s1);
      tape4Play.writeSample(2, i, s0);
      tape4Play.writeSample(3, i, s1);
    }
    const tr4Play = new TransportEngine(len144, TEAC_144_HARDWARE_CONFIG.transport, TEAC_144_CASSETTE_FORMAT, {
      hasZeroReturn: false,
    });
    const k4Play = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape4Play, tr4Play, TEAC_144_HARDWARE_CONFIG);
    for (let ch = 0; ch < 4; ch++) {
      k4Play.setChannelState(ch, makeChannel((ch + 1) as 1 | 2 | 3 | 4, { inputSelect: 'tape', fader: 0.7 }), true);
    }
    tr4Play.pressPlay();
    const trkOut: [Float32Array, Float32Array, Float32Array, Float32Array] = [
      new Float32Array(block),
      new Float32Array(block),
      new Float32Array(block),
      new Float32Array(block),
    ];
    let trackEnergies = [0, 0, 0, 0];
    for (let b = 0; b < 40; b++) {
      k4Play.processBlock({
        inputs: [zero, zero, zero, zero],
        outputs: [outL, outR],
        trackOutputs: trkOut,
        blockSize: block,
      });
      if (b >= 20) {
        for (let t = 0; t < 4; t++) {
          for (let j = 0; j < block; j++) {
            trackEnergies[t] += trkOut[t][j] * trkOut[t][j];
          }
        }
      }
    }
    expect(trackEnergies[0]).toBeGreaterThan(0.02);
    expect(trackEnergies[1]).toBeGreaterThan(0.02);
    expect(trackEnergies[2]).toBeGreaterThan(0.02);
    expect(trackEnergies[3]).toBeGreaterThan(0.02);

    // Zero regression verification on TASCAM 244 (still strictly DBX Type II, 0 change)
    const len244 = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
    const setup244 = (useDefault: boolean) => {
      const tp = new SparseTapeMedium(len244, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
      for (let i = 0; i < 16000; i++) {
        tp.writeSample(0, i, 0.06 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
      }
      const tr = useDefault
        ? new TransportEngine(len244)
        : new TransportEngine(len244, TASCAM_244_HARDWARE_CONFIG.transport, TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
      const kr = useDefault
        ? new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tp, tr)
        : new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tp, tr, TASCAM_244_HARDWARE_CONFIG);
      kr.setUniversalRoutingConfig(createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES), true);
      kr.setDbxEnabled(true);
      expect(kr.isDolbyBEnabled()).toBe(false);
      tr.pressPlay();
      return renderKernelOffline({ kernel: kr, totalSamples: 16000, blockSize: 256 });
    };
    const rA = setup244(true);
    const rB = setup244(false);
    let maxDiff = 0;
    for (let i = 0; i < 16000; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(rA.left[i] - rB.left[i]), Math.abs(rA.right[i] - rB.right[i]));
    }
    expect(maxDiff).toBe(0);
  });

  it('5. TEAC 144 en AudioEngine: Dolby B permanente sin DBX II, fidelidad en Bounce y Mixdown WAV', () => {
    const engine144 = new AudioEngine(undefined, { machineId: 'teac-144' });
    engine144.insertNewBlankCassette({ label: 'Dolby Bounce Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });

    expect(engine144.isDolbyBEnabled()).toBe(true);
    // Attempting to enable DBX Type II on TEAC 144 must remain blocked (no DBX circuit on 144)
    engine144.setDbxEnabled(true);
    expect(engine144.getSnapshot().session.mixer.dbxGlobalEnabled).toBe(false);

    // Pre-encode Track 1 (low-level 4.5 kHz) and Track 2 (650 Hz) with DolbyBEncoder
    const tape = engine144.getTapeMedium();
    const sr = PROJECT_SAMPLE_RATE;
    const enc1 = new DolbyBEncoder(sr);
    const enc2 = new DolbyBEncoder(sr);
    const sampleCount = 48000;
    for (let i = 0; i < sampleCount; i++) {
      tape.writeSample(0, i, enc1.processSample(0.03 * Math.sin((2 * Math.PI * 4500 * i) / sr)));
      tape.writeSample(1, i, enc2.processSample(0.06 * Math.sin((2 * Math.PI * 650 * i) / sr)));
    }
    const ch0 = engine144.getSnapshot().session.mixer.channels[0];
    const ch1 = engine144.getSnapshot().session.mixer.channels[1];
    engine144.updateChannel(0, { ...ch0, inputSelect: 'tape', fader: 0.72, pan: 0 });
    engine144.updateChannel(1, { ...ch1, inputSelect: 'tape', fader: 0.72, pan: 0 });
    engine144.setMasterFader(0.75);

    const snapBefore = engine144.getSnapshot();
    snapBefore.session.tracks[0].recordings.push({
      id: 'rec-tr1',
      startPosition: 0,
      endPosition: 0.05,
      audioAssetId: 'asset-tr1',
      generation: 1,
      sourceMachineId: 'teac-144',
      tapeProfileId: 'tdk-sa',
      recordingLevel: 0,
      speed: 3.75,
      dbxEnabled: false,
      eraseState: 'clean',
      recordedAtIso: new Date().toISOString(),
    });
    snapBefore.session.tracks[1].recordings.push({
      id: 'rec-tr2',
      startPosition: 0,
      endPosition: 0.05,
      audioAssetId: 'asset-tr2',
      generation: 1,
      sourceMachineId: 'teac-144',
      tapeProfileId: 'tdk-sa',
      recordingLevel: 0,
      speed: 3.75,
      dbxEnabled: false,
      eraseState: 'clean',
      recordedAtIso: new Date().toISOString(),
    });

    // Bounce Tracks 1 & 2 onto Track 3 -> passes through 2 Dolby Decoders -> Mixer -> Dolby Encoder -> Tape
    const bounceRes = engine144.bounceTracks([0, 1], 2);
    expect(bounceRes.ok).toBe(true);

    // Verify bounced signal on Track 3 exists (non-zero Dolby-encoded tape signal) and Track 1/2 stay intact
    const bouncedBuf = new Float32Array(24000);
    tape.readBlock(2, 12000, bouncedBuf, 24000);
    expect(measureRms(bouncedBuf, 2000, 22000)).toBeGreaterThan(0.01);

    // Export stereo mixdown listening ONLY to bounced Track 3 (CH 3 -> TAPE, others OFF)
    engine144.updateChannel(0, { ...ch0, inputSelect: 'off' });
    engine144.updateChannel(1, { ...ch1, inputSelect: 'off' });
    const ch2 = engine144.getSnapshot().session.mixer.channels[2];
    engine144.updateChannel(2, { ...ch2, inputSelect: 'tape', fader: 0.75, pan: 0 });

    const mixRes = engine144.renderStereoMixdown('TEAC Mixdown Test');
    expect(mixRes.wavBlob.size).toBeGreaterThan(44);
    expect(mixRes.externalSupport.leftChannel.length).toBeGreaterThan(24000);
    expect(measureRms(mixRes.externalSupport.leftChannel, 10000, 36000)).toBeGreaterThan(0.015);

    // CATSAM 244 keeps DBX Type II independently when switched or instantiated separately
    const engine244 = new AudioEngine(undefined, { machineId: 'tascam-244' });
    expect(engine244.isDolbyBEnabled()).toBe(false);
    expect(engine244.getSnapshot().session.mixer.dbxGlobalEnabled).toBe(true);

    engine144.dispose();
    engine244.dispose();
  }, 30000);
});
