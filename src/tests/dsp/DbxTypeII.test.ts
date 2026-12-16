import { describe, expect, it } from 'vitest';
import {
  DBX_TYPE_II_CONFIG,
  DbxTypeIIDecoder,
  DbxTypeIIEncoder,
} from '../../dsp/noise-reduction/DbxTypeII';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';

function rmsSlice(buf: Float32Array, start: number): number {
  let s = 0;
  for (let i = start; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / Math.max(1, buf.length - start));
}

describe('Spec 20.D & 10.5: DBX Type II Encoder/Decoder Suite', () => {
  const sr = 44100;

  it('keeps exact 244 hardware curve marked PENDING while implementing complementary 2:1 / 1:2 RMS NR', () => {
    expect(DBX_TYPE_II_CONFIG.measured244Curve.certainty).toBe('PENDING');
    expect(DBX_TYPE_II_CONFIG.compressionRatio.value).toBe(2.0);
  });

  it('compresses low/high dynamic spread 2:1 at encoder and recovers complementary linearity across levels at decoder', () => {
    const runDbxLoop = (amp: number) => {
      const enc = new DbxTypeIIEncoder(sr);
      const dec = new DbxTypeIIDecoder(sr);
      const n = 22050;
      const inBuf = new Float32Array(n);
      const encBuf = new Float32Array(n);
      const decBuf = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = amp * Math.sin((2 * Math.PI * 1000 * i) / sr);
        inBuf[i] = x;
        const e = enc.processSample(x);
        encBuf[i] = e;
        decBuf[i] = dec.processSample(e);
      }
      return {
        inRms: rmsSlice(inBuf, 11025),
        encRms: rmsSlice(encBuf, 11025),
        decRms: rmsSlice(decBuf, 11025),
      };
    };

    const low = runDbxLoop(NOMINAL_0VU_INTERNAL * 0.1); // -20 dB
    const high = runDbxLoop(NOMINAL_0VU_INTERNAL * 2.0); // +6 dB

    // Encoder compresses dynamic range ~2:1 (26 dB input span narrows significantly on tape)
    const inputSpanRatio = high.inRms / low.inRms; // 20x
    const encodedSpanRatio = high.encRms / low.encRms;
    expect(encodedSpanRatio).toBeLessThan(inputSpanRatio * 0.45);

    // Decoder recovers original dynamic span accurately
    const decodedSpanRatio = high.decRms / low.decRms;
    expect(decodedSpanRatio / inputSpanRatio).toBeGreaterThan(0.8);
    expect(decodedSpanRatio / inputSpanRatio).toBeLessThan(1.25);
  });

  it('reduces tape background noise floor cleanly on quiet passages, tracks transients, and exhibits mistracking when miscalibrated', () => {
    const enc = new DbxTypeIIEncoder(sr);
    const dec = new DbxTypeIIDecoder(sr);
    const tape = new MagneticTapeStage(sr);
    tape.configure('tdk-sa', 0.5, 1.0);

    // 1. Quiet tape noise reduction (silence passed through tape)
    const n = 22050;
    const rawTapeNoise = new Float32Array(n);
    const dbxNoise = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const e = enc.processSample(0);
      const m = tape.processRecordSample(e);
      const pb = tape.processPlaybackSample(m, true);
      rawTapeNoise[i] = pb;
      dbxNoise[i] = dec.processSample(pb);
    }
    expect(rmsSlice(dbxNoise, 11025)).toBeLessThan(rmsSlice(rawTapeNoise, 11025) * 0.25);

    // 2. Transient burst + envelope tracking
    enc.reset();
    dec.reset();
    for (let i = 0; i < 4000; i++) {
      const sig = (i > 1000 && i < 2000 ? 0.35 : 0.005) * Math.sin((2 * Math.PI * 800 * i) / sr);
      const y = dec.processSample(enc.processSample(sig));
      expect(Number.isFinite(y)).toBe(true);
    }
    expect(enc.getRmsEnvelope()).toBeGreaterThan(0);

    // 3. Mistracking test: 6 dB level drop between encoder and decoder causes exaggerated expansion (>12 dB output drop)
    enc.reset();
    dec.reset();
    const refOut = new Float32Array(n);
    const mistrackOut = new Float32Array(n);
    const decMis = new DbxTypeIIDecoder(sr);
    for (let i = 0; i < n; i++) {
      const x = 0.08 * Math.sin((2 * Math.PI * 1000 * i) / sr);
      const e = enc.processSample(x);
      refOut[i] = dec.processSample(e);
      mistrackOut[i] = decMis.processSample(e * 0.5); // -6 dB tape dropout/mistrack
    }
    const mistrackDrop = rmsSlice(mistrackOut, 11025) / rmsSlice(refOut, 11025);
    expect(mistrackDrop).toBeLessThan(0.32); // 1:2 expansion turns -6 dB tape drop into ~ -12 dB!
  });

  it('demonstrates tape saturation & HF loss interaction when overdriving DBX into CrO2 tape', () => {
    const enc = new DbxTypeIIEncoder(sr);
    const dec = new DbxTypeIIDecoder(sr);
    const tape = new MagneticTapeStage(sr);
    tape.configure('tdk-sa', 0.5, 1.0);

    const n = 16384;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Very hot 8 kHz tone pushed into pre-emphasis + SOL tape limit
      const x = 0.45 * Math.sin((2 * Math.PI * 8000 * i) / sr);
      const m = tape.processRecordSample(enc.processSample(x));
      out[i] = dec.processSample(tape.processPlaybackSample(m, true));
    }
    // High-level 8kHz undergoes SOL compression + DBX mistracking HF loss while remaining finite & non-zero
    const outRms = rmsSlice(out, 8192);
    expect(outRms).toBeGreaterThan(0.001);
    expect(outRms).toBeLessThan(0.05);
  });

  it('Etapa 1 regression: measures unbiased true RMS (no crest-factor peak bias) and resets to 0 for fast low-level cold-start convergence', () => {
    const dec = new DbxTypeIIDecoder(sr);
    expect(dec.getRmsEnvelope()).toBe(0);

    // 1. Steady 400 Hz sine (inside 45 Hz - 9.5 kHz sidechain passband) at 0 VU (0.1 peak => 0.1/sqrt(2) RMS)
    const amp = NOMINAL_0VU_INTERNAL;
    const expectedRms = amp / Math.SQRT2;
    for (let i = 0; i < Math.floor(sr * 0.25); i++) {
      dec.processSample(amp * Math.sin((2 * Math.PI * 400 * i) / sr));
    }
    const measuredErrPct = Math.abs(dec.getRmsEnvelope() - expectedRms) / expectedRms;
    expect(measuredErrPct).toBeLessThan(0.015);

    // 2. Cold start at -30 VU @ 45 Hz after reset(): rmsSq=0 eliminates -7 dB bias from former 0 VU^2 init
    dec.reset();
    expect(dec.getRmsEnvelope()).toBe(0);
    const enc = new DbxTypeIIEncoder(sr);
    expect(enc.getRmsEnvelope()).toBe(0);

    const lowAmp = NOMINAL_0VU_INTERNAL * Math.pow(10, -30 / 20);
    const samples200ms = Math.floor(sr * 0.2);
    const steadySamples = Math.floor(sr * 1.0);
    let envAt200ms = 0;
    for (let i = 0; i < steadySamples; i++) {
      dec.processSample(lowAmp * Math.sin((2 * Math.PI * 45 * i) / sr));
      if (i === samples200ms - 1) {
        envAt200ms = dec.getRmsEnvelope();
      }
    }
    const steadyEnv = dec.getRmsEnvelope();
    const err200msDb = Math.abs(20 * Math.log10(envAt200ms / Math.max(1e-12, steadyEnv)));
    expect(err200msDb).toBeLessThan(0.25);
  });
});
