import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { FOSTEX_250_HEAD_PROFILE } from '../../dsp/heads/Fostex250HeadStage';
import { TASCAM_244_HEAD_5600064600_PROFILE } from '../../dsp/heads/Tascam244Head5600064600';
import { TEAC_144_HEAD_60574550_PROFILE } from '../../dsp/heads/Teac144Head60574550';
import {
  evaluateYamahaMt44WallaceGapLoss,
  YAMAHA_MT44_HEAD_PROFILE,
  YamahaMt44PlaybackHeadStage,
  YamahaMt44RecordHeadStage,
} from '../../dsp/heads/YamahaMt44HeadStage';
import { Mt44DolbyNe652Channel } from '../../dsp/noise-reduction/Mt44DolbyNe652';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/ChannelPreamp';
import { Mt44MagneticTapeChannel } from '../../dsp/tape/Mt44MagneticTapeProcessor';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultMm30SessionState, Mm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import { Mt44RecorderUnit } from '../../machines/yamahaMt44/Mt44RecorderUnit';
import { createDefaultPb44SessionState, Pb44SessionState } from '../../machines/yamahaMt44/Pb44PatchbayUnit';
import {
  YAMAHA_MT44_CONFIG,
  YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
  YAMAHA_MT44_STEREO_CASSETTE_FORMAT,
} from '../../machines/yamahaMt44/YamahaMt44Config';
import { YAMAHA_MT44_HARDWARE_CONFIG } from '../../machines/yamahaMt44/YamahaMt44HardwareConfig';
import type { YamahaMt44SystemSessionExtension } from '../../machines/yamahaMt44/YamahaMt44Types';
import { createDefaultYamahaMt44SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine } from '../../session/Session';

function measureGainAndPhase(
  processSample: (x: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE,
  amp = NOMINAL_0VU_INTERNAL
): { gainDb: number; phaseDeg: number; peakOut: number; rmsIn: number; rmsOut: number } {
  const settleSamples = Math.floor(sampleRate * 0.25);
  const measureSamples = Math.floor(sampleRate * 0.25);
  const w = (2 * Math.PI * freqHz) / sampleRate;

  let inSq = 0;
  let outSq = 0;
  let peakOut = 0;
  let re = 0;
  let im = 0;

  for (let i = 0; i < settleSamples + measureSamples; i++) {
    const x = amp * Math.sin(w * i);
    const y = processSample(x);
    if (i >= settleSamples) {
      inSq += x * x;
      outSq += y * y;
      const ay = Math.abs(y);
      if (ay > peakOut) peakOut = ay;
      re += y * Math.sin(w * i);
      im += y * Math.cos(w * i);
    }
  }

  const rmsIn = Math.sqrt(inSq / measureSamples);
  const rmsOut = Math.sqrt(outSq / measureSamples);
  const gainDb = 20 * Math.log10(Math.max(1e-12, rmsOut) / Math.max(1e-12, rmsIn));
  const phaseRad = Math.atan2(im, re);
  let phaseDeg = (phaseRad * 180) / Math.PI;
  if (phaseDeg > 0.5) phaseDeg -= 360;
  return { gainDb, phaseDeg, peakOut, rmsIn, rmsOut };
}

function measureToneRms(buf: Float32Array, freqHz: number, sampleRate = PROJECT_SAMPLE_RATE): number {
  const start = Math.floor(buf.length * 0.25);
  const end = Math.max(start + 1, Math.floor(buf.length * 0.85));
  const totalLen = end - start;
  const segLen = freqHz >= 2000 ? Math.min(totalLen, Math.max(512, Math.floor(sampleRate * 0.025))) : totalLen;
  const segCount = Math.max(1, Math.floor(totalLen / segLen));
  const offsets = freqHz >= 2000 ? [-0.0035, -0.0023, -0.0012, 0, 0.0012, 0.0023, 0.0035] : [0];

  let sumPower = 0;
  for (let seg = 0; seg < segCount; seg++) {
    const segStart = start + seg * segLen;
    let bestRms = 0;
    for (let o = 0; o < offsets.length; o++) {
      const f = freqHz * (1 + offsets[o]);
      const w = (2 * Math.PI * f) / sampleRate;
      let re = 0;
      let im = 0;
      let winSum = 0;
      for (let i = 0; i < segLen; i++) {
        const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (segLen - 1)));
        const x = buf[segStart + i] * hann;
        re += x * Math.cos(w * i);
        im -= x * Math.sin(w * i);
        winSum += hann;
      }
      const rms = (Math.sqrt(re * re + im * im) / Math.max(1e-9, winSum)) * Math.SQRT2;
      if (rms > bestRms) bestRms = rms;
    }
    sumPower += bestRms * bestRms;
  }
  return Math.sqrt(sumPower / segCount);
}

function measureSignalRms(buf: Float32Array, startFrac = 0.25, endFrac = 0.85): number {
  const start = Math.floor(buf.length * startFrac);
  const end = Math.max(start + 1, Math.floor(buf.length * endFrac));
  let sq = 0;
  for (let i = start; i < end; i++) {
    sq += buf[i] * buf[i];
  }
  return Math.sqrt(sq / (end - start));
}

function makeSine(length: number, freqHz: number, amp: number, sampleRate = PROJECT_SAMPLE_RATE): Float32Array {
  const out = new Float32Array(length);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin(w * i);
  }
  return out;
}

describe('C.A.S.E.: Cabezal Yamaha MT44 (1983) — Modelo DSP independiente e integrado', () => {
  it('1. Identificación del perfil y clasificación estricta VERIFIED / APPROXIMATION / PENDING (sin inventar P/N ni geometrías)', () => {
    // VERIFIED
    expect(YAMAHA_MT44_HEAD_PROFILE.manufacturer.value).toBe('Yamaha');
    expect(YAMAHA_MT44_HEAD_PROFILE.manufacturer.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.model.value).toBe('MT44');
    expect(YAMAHA_MT44_HEAD_PROFILE.model.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.releaseYear.value).toBe(1983);
    expect(YAMAHA_MT44_HEAD_PROFILE.releaseYear.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.transportMechanism.value).toBe('CM270A');
    expect(YAMAHA_MT44_HEAD_PROFILE.transportMechanism.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.recPlayCoreMaterial.value).toContain('Hard Permalloy');
    expect(YAMAHA_MT44_HEAD_PROFILE.recPlayCoreMaterial.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.eraseHeadMaterial.value).toContain('Ferrite');
    expect(YAMAHA_MT44_HEAD_PROFILE.eraseHeadMaterial.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.nominalSpeedMetersPerSec.value).toBe(0.047625);
    expect(YAMAHA_MT44_HEAD_PROFILE.nominalSpeedMetersPerSec.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.recommendedTapeBiasType.value).toContain('Type II');
    expect(YAMAHA_MT44_HEAD_PROFILE.recommendedTapeBiasType.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.tapeEqMicroseconds.value).toBe(70);
    expect(YAMAHA_MT44_HEAD_PROFILE.tapeEqMicroseconds.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.biasOscillatorFrequencyHz.value).toBe(85000);
    expect(YAMAHA_MT44_HEAD_PROFILE.biasOscillatorFrequencyHz.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.noiseReductionArchitecture.value).toContain('Dolby B / Dolby C');
    expect(YAMAHA_MT44_HEAD_PROFILE.noiseReductionArchitecture.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.channelSeparationSpecDb.value).toBe(50);
    expect(YAMAHA_MT44_HEAD_PROFILE.channelSeparationSpecDb.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.erasureSpecDb.value).toBe(70);
    expect(YAMAHA_MT44_HEAD_PROFILE.erasureSpecDb.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.publishedFrequencyResponseSpec.value).toContain('40 Hz–14 kHz');
    expect(YAMAHA_MT44_HEAD_PROFILE.publishedFrequencyResponseSpec.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_HEAD_PROFILE.contemporary1983ReviewReference.value).toContain('20 Hz–16 kHz');
    expect(YAMAHA_MT44_HEAD_PROFILE.contemporary1983ReviewReference.certainty).toBe('VERIFIED');

    // PENDING (never fabricated)
    expect(YAMAHA_MT44_HEAD_PROFILE.partNumber.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.partNumber.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.documentedGapLengthMeters.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.documentedGapLengthMeters.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.poleDimensions.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.poleDimensions.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.coilInductanceHenries.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.coilInductanceHenries.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.dcResistanceOhms.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.dcResistanceOhms.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.parasiticCapacitanceFarads.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.parasiticCapacitanceFarads.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.parasiticSelfResonanceHz.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.parasiticSelfResonanceHz.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.corePermeabilityAndComposition.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.corePermeabilityAndComposition.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.isolatedHeadLossCurve.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.isolatedHeadLossCurve.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_HEAD_PROFILE.isolatedHeadBump.value).toBeNull();
    expect(YAMAHA_MT44_HEAD_PROFILE.isolatedHeadBump.certainty).toBe('PENDING');

    // APPROXIMATION & YamahaMt44Config alignment
    expect(YAMAHA_MT44_HEAD_PROFILE.prototypeEffectiveGapMeters.certainty).toBe('APPROXIMATION');
    expect(YAMAHA_MT44_HEAD_PROFILE.recordCoreLossCornerHz.certainty).toBe('APPROXIMATION');
    expect(YAMAHA_MT44_HEAD_PROFILE.playbackCoreLossCornerHz.certainty).toBe('APPROXIMATION');
    expect(YAMAHA_MT44_CONFIG.heads.effectiveGapMeters.value).toBeNull();
    expect(YAMAHA_MT44_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_CONFIG.heads.prototypeGapMeters?.value).toBe(
      YAMAHA_MT44_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    );
  });

  it('2. Verificación explícita de velocidad nominal física de 0.047625 m/s (1⅞ ips) y no reutilización de TEAC 144 / TASCAM 244 / Fostex 250', () => {
    const mt44Speed = YAMAHA_MT44_HEAD_PROFILE.nominalSpeedMetersPerSec.value;
    expect(mt44Speed).toBe(0.047625);
    expect(mt44Speed).not.toBe(0.09525);
    expect(mt44Speed).not.toBe(TEAC_144_HEAD_60574550_PROFILE.nominalSpeedMetersPerSec.value);
    expect(mt44Speed).not.toBe(TASCAM_244_HEAD_5600064600_PROFILE.nominalSpeedMetersPerSec.value);
    expect(mt44Speed).not.toBe(FOSTEX_250_HEAD_PROFILE.nominalSpeedMetersPerSec.value);

    const gapMt44 = YAMAHA_MT44_HEAD_PROFILE.prototypeEffectiveGapMeters.value;
    expect(gapMt44).not.toBe(TEAC_144_HEAD_60574550_PROFILE.effectiveGapMeters.value);
    expect(gapMt44).not.toBe(TASCAM_244_HEAD_5600064600_PROFILE.prototypeEffectiveGapMeters.value);
    expect(gapMt44).not.toBe(FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters.value);

    const recHead = new YamahaMt44RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    expect(recHead.getNominalSpeedMetersPerSec()).toBe(0.047625);
    expect(pbHead.getNominalSpeedMetersPerSec()).toBe(0.047625);
    expect(pbHead.getEffectiveGapNullHz()).toBeCloseTo(0.047625 / gapMt44, 1);
  });

  it('3. Etapa aislada de grabación YamahaMt44RecordHeadStage: 0 dB @ DC/1 kHz, rolloff HF causal y sensibilidad dinámica', () => {
    const freqs = [40, 100, 1000, 5000, 10000, 14000, 18000];
    const gains: number[] = [];
    const phases: number[] = [];

    for (const f of freqs) {
      const rec = new YamahaMt44RecordHeadStage(PROJECT_SAMPLE_RATE);
      expect(rec.partNumber).toBeNull();
      const m = measureGainAndPhase((x) => rec.processRecordSample(x), f, PROJECT_SAMPLE_RATE);
      gains.push(m.gainDb);
      phases.push(m.phaseDeg);
      expect(Number.isFinite(m.gainDb)).toBe(true);
      expect(m.peakOut).toBeLessThanOrEqual(NOMINAL_0VU_INTERNAL * 1.001);
      expect(m.gainDb).toBeLessThanOrEqual(0.01);
    }

    expect(Math.abs(gains[0])).toBeLessThan(0.01);
    expect(Math.abs(gains[2])).toBeLessThan(0.02);
    expect(gains[5]).toBeLessThan(-0.02);
    expect(gains[5]).toBeGreaterThan(-0.6);
    expect(gains[6]).toBeLessThan(gains[5]);

    for (let i = 1; i < freqs.length; i++) {
      expect(gains[i]).toBeLessThanOrEqual(gains[i - 1] + 1e-4);
      expect(phases[i]).toBeLessThan(phases[i - 1]);
    }

    const dynRec = new YamahaMt44RecordHeadStage(PROJECT_SAMPLE_RATE);
    const nomCorner = dynRec.getEffectiveRecordCornerHz();
    dynRec.updateDynamicHeadGeometry(1.0, 0.047625 * 0.9, 0, true);
    expect(dynRec.getEffectiveRecordCornerHz()).toBeLessThan(nomCorner);
    const slowerCorner = dynRec.getEffectiveRecordCornerHz();
    dynRec.updateDynamicHeadGeometry(0.75, 0.047625 * 0.9, 0.25, true);
    expect(dynRec.getEffectiveRecordCornerHz()).toBeLessThan(slowerCorner);
  });

  it('4. Etapa aislada de reproducción YamahaMt44PlaybackHeadStage: sin 70 µs/Dolby, contorno LF neutro por defecto, espaciado y azimut', () => {
    // Neutral LF by default while isolatedHeadBump is PENDING
    for (const f of [25, 52, 100, 1000]) {
      const pb = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      expect(pb.partNumber).toBeNull();
      const m = measureGainAndPhase((x) => pb.processPlaybackSample(x), f, PROJECT_SAMPLE_RATE);
      expect(Math.abs(m.gainDb)).toBeLessThan(0.05);
    }

    // Optional configurable LF contour when calibrated explicitly
    const pbBump = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE, {
      headBumpFreqHz: 52,
      headBumpGainDb: 1.5,
      headBumpQ: 1.15,
    });
    expect(measureGainAndPhase((x) => pbBump.processPlaybackSample(x), 52).gainDb).toBeGreaterThan(1.0);

    // Linear 1:1 scaling across signal levels (no Dolby B/C inside head)
    const gLow = measureGainAndPhase(
      (x) => new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE).processPlaybackSample(x),
      4000,
      PROJECT_SAMPLE_RATE,
      0.005
    ).gainDb;
    const gHigh = measureGainAndPhase(
      (x) => new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE).processPlaybackSample(x),
      4000,
      PROJECT_SAMPLE_RATE,
      0.22
    ).gainDb;
    expect(Math.abs(gLow - gHigh)).toBeLessThan(1e-6);

    // Dynamic spacing & azimuth attenuation
    const pbClean = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const pbDegraded = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    pbDegraded.updateDynamicHeadGeometry(1.0, 0.047625, 0.25, true, 3.0);
    const g10kClean = measureGainAndPhase((x) => pbClean.processPlaybackSample(x), 10000).gainDb;
    const g10kDegraded = measureGainAndPhase((x) => pbDegraded.processPlaybackSample(x), 10000).gainDb;
    expect(g10kDegraded).toBeLessThan(g10kClean - 2.0);
  });

  it('5. Cadena completa grabación -> cinta -> reproducción (Mt44RecorderUnit + Tascam244DspKernel)', () => {
    const len = getCassettePhysicalLengthMetersForFormat('C-60', YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT);
    const tape = new SparseTapeMedium(len, YAMAHA_MT44_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE, 4);
    const tr = new TransportEngine(
      len,
      YAMAHA_MT44_HARDWARE_CONFIG.transport,
      YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
      extractTransportControls(YAMAHA_MT44_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, YAMAHA_MT44_HARDWARE_CONFIG);

    for (let ch = 0; ch < 4; ch++) {
      expect(kernel.getYamahaMt44RecordHeadStage(ch)).toBeInstanceOf(YamahaMt44RecordHeadStage);
      expect(kernel.getYamahaMt44PlaybackHeadStage(ch)).toBeInstanceOf(YamahaMt44PlaybackHeadStage);
      expect(kernel.getTeac144RecordHeadStage(ch)).toBeNull();
      expect(kernel.getTascam244RecordHeadStage(ch)).toBeNull();
      expect(kernel.getFostex250RecordHeadStage(ch)).toBeNull();
    }

    const ext = createDefaultYamahaMt44SystemSessionExtension();
    const mm30 = createDefaultMm30SessionState();
    mm30.channels[0].inputSource = 'mic-line';
    mm30.channels[0].fader = 0.75;
    mm30.masterFader = 0.75;
    ext.mm30 = mm30 as unknown as Record<string, unknown>;
    ext.mt44.tracks[0].mode = 'rec';
    ext.mt44.tracks[0].dolbyMode = 'dolby-c';
    kernel.applyYamahaMt44Extension(ext);

    const nRec = 24000;
    const in0 = makeSine(nRec, 1000, 0.25);
    const zero = new Float32Array(nRec);
    kernel.getYamahaMt44System()!.mt44.pressRecord();
    renderKernelOffline({ kernel, totalSamples: nRec, blockSize: 256, inputs: [in0, zero, zero, zero] });
    kernel.getYamahaMt44System()!.mt44.pressStop();

    let tapeSq = 0;
    for (let i = 8000; i < 20000; i++) {
      const s = tape.readSample(0, i);
      tapeSq += s * s;
    }
    expect(Math.sqrt(tapeSq / 12000)).toBeGreaterThan(0.01);

    kernel.getYamahaMt44System()!.mt44.seekToMeters(0);
    ext.mt44.tracks[0].mode = 'play';
    mm30.channels[0].inputSource = 'tape';
    kernel.applyYamahaMt44Extension(ext);
    kernel.getYamahaMt44System()!.mt44.pressPlay();
    const pb = renderKernelOffline({ kernel, totalSamples: 20000, blockSize: 256 });
    expect(measureSignalRms(pb.left, 0.4, 0.9)).toBeGreaterThan(0.02);
  });

  it('6. Respuesta en frecuencia y fase causal (cero latencia añadida, fase monótona sin picos artificiales)', () => {
    const freqs = [40, 100, 315, 1000, 4000, 10000, 14000, 16000];
    const gains: number[] = [];
    const phases: number[] = [];
    for (const f of freqs) {
      const rec = new YamahaMt44RecordHeadStage(PROJECT_SAMPLE_RATE);
      const pb = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const m = measureGainAndPhase(
        (x) => pb.processPlaybackSample(rec.processRecordSample(x)),
        f,
        PROJECT_SAMPLE_RATE
      );
      gains.push(m.gainDb);
      phases.push(m.phaseDeg);
      expect(m.gainDb).toBeLessThanOrEqual(0.02);
    }

    for (let i = 1; i < freqs.length; i++) {
      expect(gains[i]).toBeLessThanOrEqual(gains[i - 1] + 1e-4);
      expect(phases[i]).toBeLessThan(phases[i - 1]);
    }
  });

  it('7 & 8. Coherencia con especificación oficial 40 Hz–14 kHz ±3 dB y referencia secundaria 20 Hz–16 kHz en cadena completa', () => {
    const testAmp = NOMINAL_0VU_INTERNAL * 0.316;
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.4);
    const runAtFreq = (freqHz: number) => {
      const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      const sine = makeSine(frames, freqHz, testAmp);
      mt44.setTrackDolbyMode(1, 'off');
      mt44.setTrackRecLevel(1, 0.75);
      mt44.setTrackMode(1, 'rec');
      mt44.pressRecord();
      mt44.processBlock([sine, null, null, null], frames);
      mt44.pressStop();
      mt44.seekToMeters(0);
      mt44.setTrackMode(1, 'play');
      mt44.pressPlay();
      const out = mt44.processBlock([null, null, null, null], frames).lineOut[0];
      mt44.pressStop();
      return 20 * Math.log10(measureToneRms(out, freqHz) / measureToneRms(sine, freqHz));
    };

    const g1k = runAtFreq(1000);
    // 7. Official manufacturer spec: 40 Hz–14 kHz ±3 dB
    for (const f of [40, 100, 315, 4000, 10000, 14000]) {
      const rel = runAtFreq(f) - g1k;
      expect(rel).toBeGreaterThanOrEqual(-3.0);
      expect(rel).toBeLessThanOrEqual(3.0);
    }

    // 8. Secondary contemporary 1983 review reference: 20 Hz–16 kHz without artificial boost
    const rel20 = runAtFreq(20) - g1k;
    const rel16k = runAtFreq(16000) - g1k;
    expect(rel20).toBeGreaterThanOrEqual(-3.0);
    expect(rel20).toBeLessThanOrEqual(3.0);
    // At 48 kHz cubic Hermite interpolation + SOL rolloff adds slight HF droop; verify smooth extension without cliff or boost
    expect(rel16k).toBeGreaterThan(-4.5);
    expect(rel16k).toBeLessThan(-1.0);

    // At 96 kHz (free of 48 kHz interpolation droop), full MT44 system meets 20 Hz–16 kHz within ±3 dB
    const runAtFreq96 = (freqHz: number) => {
      const sr96 = 96000;
      const n96 = Math.floor(sr96 * 0.25);
      const mt96 = new Mt44RecorderUnit({ sampleRate: sr96 });
      const sine = makeSine(n96, freqHz, testAmp * 0.5, sr96);
      mt96.setTrackDolbyMode(1, 'off');
      mt96.setTrackRecLevel(1, 0.75);
      mt96.setTrackMode(1, 'rec');
      mt96.pressRecord();
      mt96.processBlock([sine, null, null, null], n96);
      mt96.pressStop();
      mt96.seekToMeters(0);
      mt96.setTrackMode(1, 'play');
      mt96.pressPlay();
      const out = mt96.processBlock([null, null, null, null], n96).lineOut[0];
      mt96.pressStop();
      return 20 * Math.log10(measureToneRms(out, freqHz, sr96) / measureToneRms(sine, freqHz, sr96));
    };
    const rel16k96 = runAtFreq96(16000) - runAtFreq96(1000);
    expect(rel16k96).toBeGreaterThanOrEqual(-3.0);
    expect(rel16k96).toBeLessThanOrEqual(3.0);
  }, 30000);

  it('9. Pérdida de entrehierro de Wallace coherente con 0.047625 m/s (|sinc| < 0.15 dB en 44.1/48/96 kHz y cero discreto explícito en f_null)', () => {
    const gap = YAMAHA_MT44_HEAD_PROFILE.prototypeEffectiveGapMeters.value;
    const speed = YAMAHA_MT44_HEAD_PROFILE.nominalSpeedMetersPerSec.value;
    expect(speed).toBe(0.047625);

    const checkFreqs = [100, 1000, 3000, 6000, 10000, 14000, 16000, 18000];
    for (const sr of [44100, 48000, 96000]) {
      for (const f of checkFreqs) {
        const wallaceOnly = new YamahaMt44PlaybackHeadStage(sr, {
          headBumpGainDb: 0,
          playbackCoreLossCornerHz: sr * 10,
          nominalAzimuthLossDb: 0,
        });
        const m = measureGainAndPhase((x) => wallaceOnly.processPlaybackSample(x), f, sr);
        const theoreticalDb = 20 * Math.log10(evaluateYamahaMt44WallaceGapLoss(f, gap, speed));
        expect(Math.abs(m.gainDb - theoreticalDb)).toBeLessThan(0.15);
      }
    }

    // Explicit discrete transmission zero @ f_null = v / g at 192 kHz (< 0.485 * fs)
    const wallace192 = new YamahaMt44PlaybackHeadStage(192000, {
      headBumpGainDb: 0,
      playbackCoreLossCornerHz: 1000000,
      nominalAzimuthLossDb: 0,
    });
    const fNullNom = wallace192.getEffectiveGapNullHz();
    expect(fNullNom).toBeCloseTo(speed / gap, 1);
    const mNull192 = measureGainAndPhase((x) => wallace192.processPlaybackSample(x), fNullNom, 192000);
    expect(mNull192.gainDb).toBeLessThan(-35);

    // Explicit discrete transmission zero inside 96 kHz band when velocity drops to 0.5x
    const wallace96Slow = new YamahaMt44PlaybackHeadStage(96000, {
      headBumpGainDb: 0,
      playbackCoreLossCornerHz: 500000,
      nominalAzimuthLossDb: 0,
    });
    wallace96Slow.updateDynamicHeadGeometry(1.0, speed * 0.5, 0, true, 0);
    const fNullSlow = wallace96Slow.getEffectiveGapNullHz();
    expect(fNullSlow).toBeCloseTo((speed * 0.5) / gap, 1);
    const mNull96Slow = measureGainAndPhase((x) => wallace96Slow.processPlaybackSample(x), fNullSlow, 96000);
    expect(mNull96Slow.gainDb).toBeLessThan(-35);
  });

  it('10. Preservación de ecualización de cinta de 70 µs sin duplicación en el cabezal', () => {
    const pbHead = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const g1k = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 1000).gainDb;
    pbHead.reset();
    const g2274 = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 2274).gainDb;
    pbHead.reset();
    const g6000 = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 6000).gainDb;

    // Head-only response at 1 kHz & 2274 Hz is almost unity (no 70 µs 2274 Hz shelf duplicated inside head)
    expect(Math.abs(g1k)).toBeLessThan(0.05);
    expect(Math.abs(g2274 - g6000)).toBeLessThan(0.45);
    expect(YAMAHA_MT44_CONFIG.tapeStage.playbackEqCornerHz.value).toBe(2274);
  });

  it('11. Preservación del modelo equivalente de bias AC 85 kHz (sin tono PCM audible de 85 kHz y borrado ferrita > 70 dB)', () => {
    expect(YAMAHA_MT44_CONFIG.bias.oscillatorFrequencyHz.value).toBe(85000);
    const mtTape = new Mt44MagneticTapeChannel(PROJECT_SAMPLE_RATE, 0);
    const recHead = new YamahaMt44RecordHeadStage(PROJECT_SAMPLE_RATE);

    // Silence with REC MUTE active -> real bias/circuit noise floor, zero audible 85 kHz carrier
    const outSilence = new Float32Array(4096);
    for (let i = 0; i < outSilence.length; i++) {
      outSilence[i] = recHead.processRecordSample(mtTape.processRecordSample(0, true));
    }
    const rmsFloor = measureSignalRms(outSilence, 0.1, 0.9);
    expect(rmsFloor).toBeGreaterThan(1e-6);
    expect(rmsFloor).toBeLessThan(1e-3);

    // Ferrite erase residual attenuation > 70 dB preserved cleanly
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.35);
    mt44.setTrackMode(1, 'rec');
    mt44.pressRecord();
    mt44.processBlock([makeSine(frames, 440, NOMINAL_0VU_INTERNAL), null, null, null], frames);
    mt44.pressStop();
    mt44.seekToMeters(0);
    mt44.pressRecord();
    mt44.processBlock([makeSine(frames, 1800, NOMINAL_0VU_INTERNAL), null, null, null], frames);
    mt44.pressStop();
    mt44.seekToMeters(0);
    mt44.setTrackMode(1, 'play');
    mt44.pressPlay();
    const pb = mt44.processBlock([null, null, null, null], frames).lineOut[0];
    mt44.pressStop();
    const erasureDb = 20 * Math.log10(measureToneRms(pb, 1800) / Math.max(1e-12, measureToneRms(pb, 440)));
    expect(erasureDb).toBeGreaterThan(70);
  });

  it('12. Preservación de Dolby B y Dolby C (sin doble procesamiento y jerarquía SNR OFF < B < C)', () => {
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.45);
    const measureSnr = (mode: 'off' | 'dolby-b' | 'dolby-c') => {
      const mtSig = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      mtSig.setTrackDolbyMode(1, mode);
      mtSig.setTrackMode(1, 'rec');
      mtSig.pressRecord();
      mtSig.processBlock([makeSine(frames, 1000, NOMINAL_0VU_INTERNAL), null, null, null], frames);
      mtSig.pressStop();
      mtSig.seekToMeters(0);
      mtSig.setTrackMode(1, 'play');
      mtSig.pressPlay();
      const sigOut = mtSig.processBlock([null, null, null, null], frames).lineOut[0];
      mtSig.pressStop();

      const mtNoise = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      mtNoise.setTrackDolbyMode(1, mode);
      mtNoise.setTrackMode(1, 'rec');
      mtNoise.pressRecord();
      mtNoise.processBlock([new Float32Array(frames), null, null, null], frames);
      mtNoise.pressStop();
      mtNoise.seekToMeters(0);
      mtNoise.setTrackMode(1, 'play');
      mtNoise.pressPlay();
      const noiseOut = mtNoise.processBlock([null, null, null, null], frames).lineOut[0];
      mtNoise.pressStop();

      return 20 * Math.log10(measureToneRms(sigOut, 1000) / Math.max(1e-12, measureSignalRms(noiseOut, 0.3, 0.9)));
    };

    const snrOff = measureSnr('off');
    const snrB = measureSnr('dolby-b');
    const snrC = measureSnr('dolby-c');
    expect(snrOff).toBeGreaterThan(52.5);
    expect(snrB).toBeGreaterThan(snrOff + 5.0);
    expect(snrC).toBeGreaterThan(snrB + 2.0);
    expect(snrC).toBeGreaterThan(65.0);

    // No double Dolby processing inside head or Dolby stage
    const dolbySingle = new Mt44DolbyNe652Channel(PROJECT_SAMPLE_RATE);
    dolbySingle.setMode('dolby-c');
    const mtUnit = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mtUnit.setTrackDolbyMode(1, 'dolby-c');
    mtUnit.setTrackMode(1, 'rec');
    mtUnit.pressRecord();
    const quiet4k = makeSine(16000, 4000, NOMINAL_0VU_INTERNAL * 0.05);
    mtUnit.processBlock([quiet4k, null, null, null], 16000);
    mtUnit.pressStop();
    let tapeSq = 0;
    let encSq = 0;
    for (let i = 8000; i < 15000; i++) {
      const s = mtUnit.tapeMedium.readSample(0, i);
      const e = dolbySingle.processEncodeSample(quiet4k[i]);
      tapeSq += s * s;
      encSq += e * e;
    }
    const tapeDbVsSingleEnc = 10 * Math.log10(tapeSq / Math.max(1e-18, encSq));
    expect(Math.abs(tapeDbVsSingleEnc)).toBeLessThan(4.5);
  });

  it('13. Ejecución en WorkletProcessorCore con yamaha-mt44 en múltiples tamaños de bloque (64 / 128 / 256 / 512)', () => {
    for (const blockSize of [64, 128, 256, 512]) {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'yamaha-mt44');
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      ext.mt44.tracks[0].mode = 'rec';
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].inputSource = 'mic-line';
      mm30.channels[0].fader = 0.75;
      mm30.masterFader = 0.75;
      ext.mm30 = mm30 as unknown as Record<string, unknown>;
      core.handleMessage({ type: 'yamahaMt44Extension', extension: ext });
      core.handleMessage({ type: 'record' });

      const inBuf = makeSine(blockSize, 1000, 0.05);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      for (let b = 0; b < 12; b++) {
        expect(core.process([inBuf, inBuf, inBuf, inBuf], outL, outR, blockSize)).toBe(true);
      }
      for (let i = 0; i < blockSize; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
      }
    }
  });

  it('14. Ejecución en OfflineRenderer con invarianza por tamaño de bloque (64 vs 256)', () => {
    const renderAtBlockSize = (blockSize: number) => {
      const len = getCassettePhysicalLengthMetersForFormat('C-60', YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT);
      const tape = new SparseTapeMedium(
        len,
        YAMAHA_MT44_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE,
        4
      );
      for (let i = 0; i < 16000; i++) {
        tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 3000 * i) / PROJECT_SAMPLE_RATE));
      }
      const tr = new TransportEngine(
        len,
        YAMAHA_MT44_HARDWARE_CONFIG.transport,
        YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
        extractTransportControls(YAMAHA_MT44_HARDWARE_CONFIG.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, YAMAHA_MT44_HARDWARE_CONFIG);
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].inputSource = 'tape';
      mm30.channels[0].fader = 0.75;
      mm30.masterFader = 0.75;
      ext.mm30 = mm30 as unknown as Record<string, unknown>;
      kernel.applyYamahaMt44Extension(ext);
      kernel.getYamahaMt44System()!.mt44.pressPlay();
      return renderKernelOffline({ kernel, totalSamples: 14000, blockSize });
    };

    const out64 = renderAtBlockSize(64);
    const out256 = renderAtBlockSize(256);
    let maxDiff = 0;
    for (let i = 6000; i < 14000; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(out64.left[i] - out256.left[i]));
    }
    expect(maxDiff).toBeLessThan(1e-5);
  });

  it('15. Rutas directas de AudioEngine (importación, bounce, referencia, transferencia y pre-impresión demo)', () => {
    const engine = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });
    engine.insertNewBlankCassette({
      label: 'Yamaha MT44 Head Print',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    const sr = PROJECT_SAMPLE_RATE;
    const len = 16000;
    const hfSine = makeSine(len, 10000, 0.25, sr);
    engine.importFloat32ToTrack(0, hfSine, sr, '10kHz MT44 Head Print', { replaceFullTrack: true });

    const tapeMt44 = engine.getTapeMedium();
    const mtNoHead = new Mt44MagneticTapeChannel(sr, 0);
    mtNoHead.configureCassetteProfile('tdk-sa', 0.5, 1.0);
    let noHeadEnergy = 0;
    let printedEnergy = 0;
    for (let i = 8000; i < len; i++) {
      const magNoHead = mtNoHead.processRecordSample(hfSine[i] * NOMINAL_0VU_INTERNAL, false);
      const magWithHead = tapeMt44.readSample(0, i);
      noHeadEnergy += magNoHead * magNoHead;
      printedEnergy += magWithHead * magWithHead;
    }
    expect(printedEnergy).toBeGreaterThan(0);
    expect(printedEnergy).toBeLessThan(noHeadEnergy);

    // Bounce Track 1 -> Track 4
    engine.updateYamahaMt44Extension((prev) => {
      const mm30 = {
        ...createDefaultMm30SessionState(),
        ...((prev.mm30 as unknown as Partial<Mm30SessionState>) ?? {}),
      };
      mm30.channels = mm30.channels.map((ch, idx) =>
        idx === 0 ? { ...ch, inputSource: 'tape', fader: 0.75, pan: 0 } : ch
      ) as Mm30SessionState['channels'];
      mm30.masterFader = 0.75;
      const pb44 = {
        ...createDefaultPb44SessionState(),
        ...((prev.pb44 as unknown as Partial<Pb44SessionState>) ?? {}),
        mixerOutSelectors: ['tape-out', 'tape-out', 'tape-out', 'bus-l'] as Pb44SessionState['mixerOutSelectors'],
      };
      return {
        ...prev,
        mt44: {
          ...prev.mt44,
          hasReflectiveFoil: true,
          tracks: prev.mt44.tracks.map((tr, idx) =>
            idx === 3 ? { ...tr, mode: 'rec' as const, dolbyMode: 'off' as const } : { ...tr, mode: 'play' as const }
          ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
        mm30: mm30 as unknown as Record<string, unknown>,
        pb44: pb44 as unknown as Record<string, unknown>,
      };
    });
    const bounceRes = engine.bounceTracks([0], 3);
    expect(bounceRes.ok).toBe(true);
    let bounceEnergy = 0;
    for (let i = 6000; i < len; i++) {
      const s = tapeMt44.readSample(3, i);
      bounceEnergy += s * s;
    }
    expect(bounceEnergy).toBeGreaterThan(0);

    // Permanent reference & tape transfer
    const refBundle = engine.createPermanentReferenceCassetteBundle('yamaha-mt44');
    expect(refBundle.state.recordedEqMicroseconds).toBe(70);
    expect(refBundle.chunks.length).toBeGreaterThan(0);

    const xferRes = engine.executeTapeTransfer('line-outs-direct', {
      targetMachineId: 'yamaha-mt44',
      label: 'Transferencia Yamaha MT44 Head Test',
    });
    expect(xferRes.ok).toBe(true);
    expect(xferRes.bundle?.chunks.length).toBeGreaterThan(0);

    // Pre-printed demo cassette seeding path
    const demoEngine = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });
    demoEngine.resetToDemoCassette();
    const demoTape = demoEngine.getTapeMedium();
    let demoEnergy = 0;
    for (let i = 0; i < 48000; i += 32) {
      const s = demoTape.readSample(0, i);
      demoEnergy += s * s;
    }
    expect(demoEnergy).toBeGreaterThan(0);

    engine.dispose();
    demoEngine.dispose();
  }, 30000);

  it('16. Modo cassette estéreo convencional (2 pistas) sin alterar funcionamiento 4-track', () => {
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.35);

    const mtStereo = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, hasReflectiveFoil: false });
    expect(mtStereo.getOpticalSensorState().detectedFormat).toBe('stereo-cassette');
    expect(mtStereo.getOpticalSensorState().activeTrackCount).toBe(2);
    expect(mtStereo.setTrackMode(3, 'rec')).toBe(false);
    expect(mtStereo.setTrackMode(1, 'rec')).toBe(true);
    expect(mtStereo.setTrackMode(2, 'rec')).toBe(true);
    mtStereo.pressRecord();
    mtStereo.processBlock(
      [makeSine(frames, 1000, NOMINAL_0VU_INTERNAL), makeSine(frames, 2000, NOMINAL_0VU_INTERNAL), null, null],
      frames
    );
    mtStereo.pressStop();
    mtStereo.seekToMeters(0);
    mtStereo.setTrackMode(1, 'play');
    mtStereo.setTrackMode(2, 'play');
    mtStereo.pressPlay();
    const pbStereo = mtStereo.processBlock([null, null, null, null], frames);
    mtStereo.pressStop();
    expect(measureToneRms(pbStereo.lineOut[0], 1000)).toBeGreaterThan(0.03);
    expect(measureToneRms(pbStereo.lineOut[1], 2000)).toBeGreaterThan(0.03);

    // 4-track unaffected
    const mtFour = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, hasReflectiveFoil: true });
    expect(mtFour.getOpticalSensorState().detectedFormat).toBe('four-track');
    expect(mtFour.setTrackMode(3, 'rec')).toBe(true);
    expect(mtFour.setTrackMode(4, 'rec')).toBe(true);
    mtFour.pressRecord();
    mtFour.processBlock(
      [null, null, makeSine(frames, 1500, NOMINAL_0VU_INTERNAL), makeSine(frames, 3000, NOMINAL_0VU_INTERNAL)],
      frames
    );
    mtFour.pressStop();
    mtFour.seekToMeters(0);
    mtFour.setTrackMode(3, 'play');
    mtFour.setTrackMode(4, 'play');
    mtFour.pressPlay();
    const pbFour = mtFour.processBlock([null, null, null, null], frames);
    mtFour.pressStop();
    expect(measureToneRms(pbFour.lineOut[2], 1500)).toBeGreaterThan(0.03);
    expect(measureToneRms(pbFour.lineOut[3], 3000)).toBeGreaterThan(0.03);
    expect(YAMAHA_MT44_STEREO_CASSETTE_FORMAT.trackCount).toBe(2);
  });

  it('17. Paridad escalar/bloque (< 1e-12 en 44.1 / 48 / 96 kHz) y cero asignaciones de heap en tiempo real', () => {
    for (const sr of [44100, 48000, 96000]) {
      const N = 512;
      const input = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        input[i] =
          0.07 * Math.sin((2 * Math.PI * 4800 * i) / sr) +
          0.02 * Math.cos((2 * Math.PI * 10500 * i) / sr);
      }

      const recScalar = new YamahaMt44RecordHeadStage(sr);
      const recBlock = new YamahaMt44RecordHeadStage(sr);
      const recSOut = new Float64Array(N);
      const recBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);

      recScalar.updateDynamicHeadGeometry(0.84, 0.042, 0.16, false);
      recBlock.updateDynamicHeadGeometry(0.84, 0.042, 0.16, false);
      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);

      const pbScalar = new YamahaMt44PlaybackHeadStage(sr);
      const pbBlock = new YamahaMt44PlaybackHeadStage(sr);
      const pbSOut = new Float64Array(N);
      const pbBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);

      pbScalar.updateDynamicHeadGeometry(0.86, 0.041, 0.15, false, 1.5);
      pbBlock.updateDynamicHeadGeometry(0.86, 0.041, 0.15, false, 1.5);
      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);
    }

    // Zero heap allocations in realtime loops (stages + full yamaha-mt44 kernel)
    const recHead = new YamahaMt44RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new YamahaMt44PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const buf = new Float32Array(256);
    for (let i = 0; i < 256; i++) buf[i] = 0.06 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);

    const OrigFloat32 = globalThis.Float32Array;
    const OrigFloat64 = globalThis.Float64Array;
    let typedAllocCount = 0;
    const GuardedFloat32 = new Proxy(OrigFloat32, {
      construct(target, args, newTarget) {
        typedAllocCount++;
        return Reflect.construct(target, args, newTarget);
      },
    });
    const GuardedFloat64 = new Proxy(OrigFloat64, {
      construct(target, args, newTarget) {
        typedAllocCount++;
        return Reflect.construct(target, args, newTarget);
      },
    });

    (globalThis as Record<string, unknown>).Float32Array = GuardedFloat32;
    (globalThis as Record<string, unknown>).Float64Array = GuardedFloat64;
    try {
      for (let b = 0; b < 64; b++) {
        recHead.updateDynamicHeadGeometry(1.0, 0.047625, 0, false);
        recHead.processRecordBlockInPlace(buf, 256);
        pbHead.updateDynamicHeadGeometry(1.0, 0.047625, 0, false, 0);
        pbHead.processPlaybackBlock(buf, 256);
      }
      expect(typedAllocCount).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).Float32Array = OrigFloat32;
      (globalThis as Record<string, unknown>).Float64Array = OrigFloat64;
    }

    const len = getCassettePhysicalLengthMetersForFormat('C-60', YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT);
    const tape = new SparseTapeMedium(len, YAMAHA_MT44_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE, 4);
    const tr = new TransportEngine(
      len,
      YAMAHA_MT44_HARDWARE_CONFIG.transport,
      YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
      extractTransportControls(YAMAHA_MT44_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, YAMAHA_MT44_HARDWARE_CONFIG);
    const inBufs = [new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128)];
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    kernel.getYamahaMt44System()!.mt44.pressPlay();
    for (let b = 0; b < 8; b++) {
      kernel.processBlock({ inputs: inBufs, outputs: [outL, outR], blockSize: 128 });
    }
    typedAllocCount = 0;
    (globalThis as Record<string, unknown>).Float32Array = GuardedFloat32;
    (globalThis as Record<string, unknown>).Float64Array = GuardedFloat64;
    try {
      for (let b = 0; b < 32; b++) {
        kernel.processBlock({ inputs: inBufs, outputs: [outL, outR], blockSize: 128 });
      }
      expect(typedAllocCount).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).Float32Array = OrigFloat32;
      (globalThis as Record<string, unknown>).Float64Array = OrigFloat64;
    }
  });

  it('18. Aislamiento estricto y regresión cero en los otros 7 modelos (no instancian ni activan YamahaMt44HeadStage)', () => {
    const otherMachines: readonly MachineId[] = [
      'teac-144',
      'fostex-250',
      'tascam-244',
      'tascam-246',
      'clarion-5500',
      'fostex-x15',
      'cutec-mr402',
    ];

    for (const machineId of otherMachines) {
      const resolved = resolveMachineHardwareConfig(machineId);
      expect(resolved.resolvedMachineId).toBe(machineId);
      const cfg = resolved.hardwareConfig;
      const len = getCassettePhysicalLengthMetersForFormat(
        cfg.cassette.defaultLengthCode,
        cfg.cassette.defaultFormatSpec
      );
      const tape = new SparseTapeMedium(
        len,
        cfg.tapeSpeed.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE,
        cfg.controls.trackCount
      );
      const session = createInitialSessionForMachine({
        id: `iso-${machineId}`,
        cassetteId: `cass-${machineId}`,
        machineId,
        sampleRate: PROJECT_SAMPLE_RATE,
      });
      const tr = new TransportEngine(
        len,
        cfg.transport,
        cfg.cassette.defaultFormatSpec,
        extractTransportControls(cfg.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, cfg);

      for (let ch = 0; ch < 4; ch++) {
        expect(kernel.getYamahaMt44RecordHeadStage(ch)).toBeNull();
        expect(kernel.getYamahaMt44PlaybackHeadStage(ch)).toBeNull();
      }

      for (let i = 0; i < 4096; i++) {
        tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
      }
      kernel.setMasterFader(0.7, true);
      for (let ch = 0; ch < Math.min(kernel.channelCount, session.mixer.channels.length); ch++) {
        kernel.setChannelState(
          ch,
          {
            ...session.mixer.channels[ch],
            inputSelect: ch === 0 ? 'tape' : 'off',
            fader: 0.7,
            tapeCueGain: ch === 0 ? 0.7 : 0,
            monmixLevel: ch === 0 ? 0.7 : 0,
          },
          true
        );
      }
      const ext = session.machineExtensions;
      if (machineId === 'clarion-5500' && ext?.['clarion-5500']) {
        kernel.applyClarion5500Extension(ext['clarion-5500']);
      } else if (machineId === 'fostex-x15' && ext?.['fostex-x15']) {
        kernel.applyFostexX15Extension(ext['fostex-x15'], true);
      } else if (machineId === 'cutec-mr402' && ext?.['cutec-mr402']) {
        kernel.applyCutecMr402Extension(ext['cutec-mr402'], true);
      }

      tr.pressPlay();
      const rendered = renderKernelOffline({
        kernel,
        totalSamples: 4096,
        blockSize: 256,
      });
      let energy = 0;
      for (let i = 0; i < rendered.left.length; i++) {
        expect(Number.isFinite(rendered.left[i])).toBe(true);
        expect(Number.isFinite(rendered.right[i])).toBe(true);
        energy += rendered.left[i] * rendered.left[i] + rendered.right[i] * rendered.right[i];
      }
      expect(energy).toBeGreaterThan(0);
    }
  });
});
