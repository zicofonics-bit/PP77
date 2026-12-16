import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import {
  evaluateFostex250WallaceGapLoss,
  FOSTEX_250_HEAD_PROFILE,
  Fostex250PlaybackHeadStage,
  Fostex250RecordHeadStage,
} from '../../dsp/heads/Fostex250HeadStage';
import { TASCAM_244_HEAD_5600064600_PROFILE } from '../../dsp/heads/Tascam244Head5600064600';
import { TEAC_144_HEAD_60574550_PROFILE } from '../../dsp/heads/Teac144Head60574550';
import { DolbyCDecoder, DolbyCEncoder } from '../../dsp/noise-reduction/DolbyC';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  FOSTEX_250_CASSETTE_FORMAT,
  FOSTEX_250_CONFIG,
  FOSTEX_250_HARDWARE_CONFIG,
} from '../../machines/fostex250/Fostex250Config';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState, createInitialSessionForMachine } from '../../session/Session';

function makeFostexChannel(
  id: 1 | 2 | 3 | 4,
  overrides: Partial<ChannelMixerState> = {}
): ChannelMixerState {
  return {
    id,
    preampModelId: 'fostex-250',
    eqModelId: 'fostex-250',
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 300,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 4000,
    eqMidHighGainDb: 0,
    auxMode: 'post',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    busAssignGroup: '1-2',
    directOutToRecordIn: false,
    monmixLevel: 0,
    tapeCueGain: 0,
    tapeCuePan: 0,
    ...overrides,
  };
}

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

function measureSignalRms(buf: Float32Array, startFrac = 0.2, endFrac = 0.9): number {
  const start = Math.floor(buf.length * startFrac);
  const end = Math.max(start + 1, Math.floor(buf.length * endFrac));
  let sq = 0;
  for (let i = start; i < end; i++) {
    sq += buf[i] * buf[i];
  }
  return Math.sqrt(sq / (end - start));
}

describe('C.A.S.E.: Cabezal Fostex 250 (1981) — Modelo DSP independiente e integrado', () => {
  it('1. Identificación del perfil y clasificación estricta VERIFIED / APPROXIMATION / PENDING (sin inventar P/N ni reutilizar TEAC/TASCAM)', () => {
    // VERIFIED
    expect(FOSTEX_250_HEAD_PROFILE.manufacturer.value).toBe('Fostex');
    expect(FOSTEX_250_HEAD_PROFILE.manufacturer.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.model.value).toBe('Fostex 250');
    expect(FOSTEX_250_HEAD_PROFILE.model.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.releaseYear.value).toBe(1981);
    expect(FOSTEX_250_HEAD_PROFILE.releaseYear.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.recPlayCoreMaterial.value).toContain('Permalloy');
    expect(FOSTEX_250_HEAD_PROFILE.recPlayCoreMaterial.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.eraseHeadMaterial.value).toContain('Ferrite');
    expect(FOSTEX_250_HEAD_PROFILE.eraseHeadMaterial.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.nominalSpeedMetersPerSec.value).toBe(0.09525);
    expect(FOSTEX_250_HEAD_PROFILE.nominalSpeedMetersPerSec.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.tapeEqMicroseconds.value).toBe(70);
    expect(FOSTEX_250_HEAD_PROFILE.tapeEqMicroseconds.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.recommendedTapeBiasType.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.noiseReductionArchitecture.value).toContain('Dolby C');
    expect(FOSTEX_250_HEAD_PROFILE.noiseReductionArchitecture.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.publishedFrequencyResponseSpec.certainty).toBe('VERIFIED');
    expect(FOSTEX_250_HEAD_PROFILE.instrumentalTest1982Reference.certainty).toBe('VERIFIED');

    // PENDING (never fabricated)
    expect(FOSTEX_250_HEAD_PROFILE.partNumber.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.partNumber.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.documentedGapLengthMeters.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.documentedGapLengthMeters.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.coilInductanceHenries.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.coilInductanceHenries.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.dcResistanceOhms.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.dcResistanceOhms.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.parasiticCapacitanceFarads.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.parasiticCapacitanceFarads.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.parasiticSelfResonanceHz.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.parasiticSelfResonanceHz.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.corePermeabilityAndComposition.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.corePermeabilityAndComposition.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.biasOscillatorFrequencyHz.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.biasOscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.isolatedHeadLossCurve.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.isolatedHeadLossCurve.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.isolatedHeadBumpGainDb.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.isolatedHeadBumpGainDb.certainty).toBe('PENDING');
    expect(FOSTEX_250_HEAD_PROFILE.isolatedHeadBumpQ.value).toBeNull();
    expect(FOSTEX_250_HEAD_PROFILE.isolatedHeadBumpQ.certainty).toBe('PENDING');

    // APPROXIMATION & independence from TEAC 144 / TASCAM 244
    expect(FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters.certainty).toBe('APPROXIMATION');
    expect(FOSTEX_250_HEAD_PROFILE.recordCoreLossCornerHz.certainty).toBe('APPROXIMATION');
    expect(FOSTEX_250_HEAD_PROFILE.playbackCoreLossCornerHz.certainty).toBe('APPROXIMATION');
    expect(FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters.value).not.toBe(
      TASCAM_244_HEAD_5600064600_PROFILE.prototypeEffectiveGapMeters.value
    );
    expect(FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters.value).not.toBe(
      TEAC_144_HEAD_60574550_PROFILE.effectiveGapMeters.value
    );
    expect(FOSTEX_250_HEAD_PROFILE.recordCoreLossCornerHz.value).not.toBe(
      TASCAM_244_HEAD_5600064600_PROFILE.recordCoreLossCornerHz.value
    );

    // Fostex250Config keeps effectiveGapMeters PENDING while exposing prototypeGapMeters
    expect(FOSTEX_250_CONFIG.heads.effectiveGapMeters.value).toBeNull();
    expect(FOSTEX_250_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(FOSTEX_250_CONFIG.heads.prototypeGapMeters.value).toBe(
      FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    );
    expect(FOSTEX_250_CONFIG.heads.prototypeGapMeters.certainty).toBe('APPROXIMATION');
    expect(TAPE_PROFILES['tdk-sa'].mol315HzOver0VuDb.value).toBe(4.5);
    expect(TAPE_PROFILES['maxell-udxl-ii'].tapeEqMicroseconds).toBe(70);
  });

  it('2. Fostex250RecordHeadStage aislado: 0 dB @ DC/1 kHz, rolloff HF causal sin resonancias, fase monótona y sensibilidad dinámica', () => {
    const freqs = [40, 100, 1000, 5000, 10000, 14000, 18000];
    const gains: number[] = [];
    const phases: number[] = [];

    for (const f of freqs) {
      const recHead = new Fostex250RecordHeadStage(PROJECT_SAMPLE_RATE);
      expect(recHead.partNumber).toBeNull();
      const m = measureGainAndPhase((x) => recHead.processRecordSample(x), f, PROJECT_SAMPLE_RATE);
      gains.push(m.gainDb);
      phases.push(m.phaseDeg);
      expect(Number.isFinite(m.gainDb)).toBe(true);
      expect(m.peakOut).toBeLessThanOrEqual(NOMINAL_0VU_INTERNAL * 1.001);
      expect(m.gainDb).toBeLessThanOrEqual(0.01);
    }

    // DC / LF and 1 kHz / 0 VU unity
    expect(Math.abs(gains[0])).toBeLessThan(0.01);
    expect(Math.abs(gains[2])).toBeLessThan(0.02);

    // Conservative HF core loss at 10 kHz without artificial boost
    expect(gains[4]).toBeLessThan(-0.05);
    expect(gains[4]).toBeGreaterThan(-0.6);

    // Monotonic causal rolloff and phase lag
    for (let i = 1; i < freqs.length; i++) {
      expect(gains[i]).toBeLessThanOrEqual(gains[i - 1] + 1e-4);
      expect(phases[i]).toBeLessThan(phases[i - 1]);
    }

    // Dynamic velocity & engagement sensitivity
    const dynHead = new Fostex250RecordHeadStage(PROJECT_SAMPLE_RATE);
    const nomCorner = dynHead.getEffectiveRecordCornerHz();
    dynHead.updateDynamicHeadGeometry(1.0, 0.09525 * 0.85, 0, true);
    expect(dynHead.getEffectiveRecordCornerHz()).toBeLessThan(nomCorner);
    const reducedSpeedCorner = dynHead.getEffectiveRecordCornerHz();
    dynHead.updateDynamicHeadGeometry(0.75, 0.09525 * 0.85, 0.25, true);
    expect(dynHead.getEffectiveRecordCornerHz()).toBeLessThan(reducedSpeedCorner);
  });

  it('3. Fostex250PlaybackHeadStage aislado: coherencia Wallace sinc (44.1/48/96 kHz), cero explícito en f_null < 0.42*fs, spacing/azimut y sin 70 µs/Dolby C', () => {
    const gap = FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters.value;
    const speed = FOSTEX_250_HEAD_PROFILE.nominalSpeedMetersPerSec.value;
    const pbRef = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    expect(pbRef.partNumber).toBeNull();
    expect(pbRef.getEffectiveGapNullHz()).toBeCloseTo(speed / gap, 1);
    expect(pbRef.getEffectiveGapCutoffHz()).toBeCloseTo(0.44295 * (speed / gap), 1);

    // 3a. Wallace |sinc(π g f / v)| match (< 0.15 dB across 100 Hz..18 kHz @ 44.1 / 48 / 96 kHz)
    const checkFreqs = [100, 1000, 3000, 6000, 10000, 14000, 16000, 18000];
    for (const sr of [44100, 48000, 96000]) {
      for (const f of checkFreqs) {
        const wallaceOnly = new Fostex250PlaybackHeadStage(sr, {
          headBumpGainDb: 0,
          headBumpDipGainDb: 0,
          playbackCoreLossCornerHz: sr * 10,
          nominalAzimuthLossDb: 0,
        });
        const m = measureGainAndPhase((x) => wallaceOnly.processPlaybackSample(x), f, sr);
        const theoreticalDb = 20 * Math.log10(evaluateFostex250WallaceGapLoss(f, gap, speed));
        expect(Math.abs(m.gainDb - theoreticalDb)).toBeLessThan(0.15);
      }
    }

    // 3b. Explicit discrete Wallace transmission zero when f_null < 0.42 * fs (e.g. reduced tape velocity @ 96 kHz)
    const slowSpeed = 0.036; // f_null = 32727.3 Hz < 0.42 * 96000
    const wallaceZeroHead = new Fostex250PlaybackHeadStage(96000, {
      headBumpGainDb: 0,
      headBumpDipGainDb: 0,
      playbackCoreLossCornerHz: 500000,
      nominalAzimuthLossDb: 0,
    });
    wallaceZeroHead.updateDynamicHeadGeometry(1.0, slowSpeed, 0, true, 0);
    const fNullSlow = wallaceZeroHead.getEffectiveGapNullHz();
    expect(fNullSlow).toBeCloseTo(slowSpeed / gap, 1);
    const mNull = measureGainAndPhase((x) => wallaceZeroHead.processPlaybackSample(x), fNullSlow, 96000);
    expect(mNull.gainDb).toBeLessThan(-35);

    // 3c. Dynamic spacing loss & azimuth loss attenuate HF, while no 70 µs EQ or Dolby C exists inside head
    const pbClean = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const pbDegraded = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    pbDegraded.updateDynamicHeadGeometry(1.0, speed, 0.25, true, 3.0);

    const g10kClean = measureGainAndPhase((x) => pbClean.processPlaybackSample(x), 10000).gainDb;
    const g10kDegraded = measureGainAndPhase((x) => pbDegraded.processPlaybackSample(x), 10000).gainDb;
    expect(g10kDegraded).toBeLessThan(g10kClean - 2.0);

    // Linear 1:1 scaling across levels (zero Dolby C compression/expansion inside head)
    const gLowAmp = measureGainAndPhase(
      (x) => new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE).processPlaybackSample(x),
      4000,
      PROJECT_SAMPLE_RATE,
      0.004
    ).gainDb;
    const gHighAmp = measureGainAndPhase(
      (x) => new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE).processPlaybackSample(x),
      4000,
      PROJECT_SAMPLE_RATE,
      0.24
    ).gainDb;
    expect(Math.abs(gLowAmp - gHighAmp)).toBeLessThan(1e-6);
  });

  it('4. Cadena completa Grabación -> Cinta -> Reproducción a través de Tascam244DspKernel (SparseTapeMedium + crosstalk + MagneticTapeStage + Dolby C)', () => {
    const len250 = getCassettePhysicalLengthMetersForFormat('C-60', FOSTEX_250_CASSETTE_FORMAT);
    const tape = new SparseTapeMedium(
      len250,
      FOSTEX_250_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const tr = new TransportEngine(
      len250,
      FOSTEX_250_HARDWARE_CONFIG.transport,
      FOSTEX_250_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_250_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, FOSTEX_250_HARDWARE_CONFIG);

    for (let ch = 0; ch < 4; ch++) {
      expect(kernel.getFostex250RecordHeadStage(ch)).toBeInstanceOf(Fostex250RecordHeadStage);
      expect(kernel.getFostex250PlaybackHeadStage(ch)).toBeInstanceOf(Fostex250PlaybackHeadStage);
      expect(kernel.getTeac144RecordHeadStage(ch)).toBeNull();
      expect(kernel.getTascam244RecordHeadStage(ch)).toBeNull();
    }

    kernel.setUniversalRoutingConfig(
      createDefaultUniversalRoutingConfig(FOSTEX_250_HARDWARE_CONFIG.capabilities),
      true
    );
    kernel.setFostexMeterMode('recorder');
    kernel.setFostexTrackRecStates(['record', 'safe', 'safe', 'safe']);
    kernel.setChannelState(
      0,
      makeFostexChannel(1, {
        inputSelect: 'mic-line',
        busAssignGroup: '1-2',
        pan: -1,
        fader: 0.7,
      }),
      true
    );
    kernel.setMasterFader(0.7, true);
    tr.pressRecord();

    const totalRec = 32000;
    const in0 = new Float32Array(totalRec);
    const zero = new Float32Array(totalRec);
    for (let i = 0; i < totalRec; i++) {
      in0[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    }
    renderKernelOffline({
      kernel,
      totalSamples: totalRec,
      blockSize: 256,
      inputs: [in0, zero, zero, zero],
    });

    // Tape medium contains recorded signal
    let tapeSq = 0;
    for (let i = 12000; i < 24000; i++) {
      const s = tape.readSample(0, i);
      tapeSq += s * s;
    }
    expect(Math.sqrt(tapeSq / 12000)).toBeGreaterThan(0.01);

    // Playback recovery through Fostex250PlaybackHeadStage -> MagneticTapeStage -> DolbyCDecoder
    tr.restoreSnapshot({
      ...tr.getSnapshot(),
      state: 'STOP',
      positionMeters: 0,
      linearVelocityMetersPerSec: 0,
      headEngagement: 0,
    });
    kernel.resetAllDspStates();
    kernel.setFostexTrackRecStates(['safe', 'safe', 'safe', 'safe']);
    kernel.setChannelState(
      0,
      makeFostexChannel(1, {
        inputSelect: 'tape',
        busAssignGroup: '1-2',
        pan: -1,
        fader: 0.7,
      }),
      true
    );
    tr.pressPlay();

    const pb = renderKernelOffline({
      kernel,
      totalSamples: 28000,
      blockSize: 256,
      useLineOut: true,
    });
    const pbRms = measureSignalRms(pb.left, 0.7, 0.95);
    expect(pbRms).toBeGreaterThan(0.03);
    expect(pbRms).toBeLessThan(0.35);
  }, 30000);

  it('5. Referencias de respuesta de frecuencia (20 Hz–18 kHz; 40 Hz–14 kHz dentro de +2/−3 dB @ 0 VU) y referencia prueba 1982 sin forzar curva en cabezal', () => {
    expect(FOSTEX_250_HEAD_PROFILE.publishedFrequencyResponseSpec.value).toContain('20 Hz–18 kHz');
    expect(FOSTEX_250_HEAD_PROFILE.publishedFrequencyResponseSpec.value).toContain('40 Hz–14 kHz');
    expect(FOSTEX_250_HEAD_PROFILE.instrumentalTest1982Reference.value).toContain('TDK SA-X');
    expect(FOSTEX_250_HEAD_PROFILE.instrumentalTest1982Reference.value).toContain('18 Hz');
    expect(FOSTEX_250_HEAD_PROFILE.instrumentalTest1982Reference.value).toContain('16 kHz');
    expect(FOSTEX_250_HEAD_PROFILE.isolatedHeadLossCurve.certainty).toBe('PENDING');

    const measureSystemGainAt = (freqHz: number) => {
      const enc = new DolbyCEncoder(PROJECT_SAMPLE_RATE);
      const dec = new DolbyCDecoder(PROJECT_SAMPLE_RATE);
      const recHead = new Fostex250RecordHeadStage(PROJECT_SAMPLE_RATE);
      const tapeStg = new MagneticTapeStage(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.tapeStage, 0);
      tapeStg.configure('tdk-sa', 0.5, 1.0);
      const pbHead = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);

      return measureGainAndPhase(
        (x) => {
          const e = enc.processSample(x);
          const m = tapeStg.processRecordSample(e);
          const toTape = recHead.processRecordSample(m);
          const fromHead = pbHead.processPlaybackSample(toTape);
          const fromTape = tapeStg.processPlaybackSample(fromHead, true);
          return dec.processSample(fromTape);
        },
        freqHz,
        PROJECT_SAMPLE_RATE,
        NOMINAL_0VU_INTERNAL * 0.35
      ).gainDb;
    };

    const g1k = measureSystemGainAt(1000);
    const g40 = measureSystemGainAt(40) - g1k;
    const g80 = measureSystemGainAt(80) - g1k;
    const g13k = measureSystemGainAt(13000) - g1k;
    const g14k = measureSystemGainAt(14000) - g1k;

    // 40 Hz–14 kHz within +2 / -3 dB @ 0 VU (published spec)
    expect(g40).toBeGreaterThan(-3.0);
    expect(g40).toBeLessThan(2.0);
    expect(g14k).toBeGreaterThan(-3.0);
    expect(g14k).toBeLessThan(2.0);
    // Flat core midrange-to-treble reference (80 Hz - 13 kHz)
    expect(Math.abs(g80)).toBeLessThan(2.0);
    expect(g13k).toBeGreaterThan(-3.0);
    expect(g13k).toBeLessThan(2.0);
  });

  it('6. Comportamiento LF sin resonancias artificiales por defecto y contorno LF configurable sin duplicar MagneticTapeStage', () => {
    // Default playback head imposes ZERO artificial head-bump resonance while isolated amplitude/Q are PENDING
    for (const f of [20, 30, 60, 100, 1000]) {
      const pb = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const m = measureGainAndPhase((x) => pb.processPlaybackSample(x), f, PROJECT_SAMPLE_RATE);
      expect(Math.abs(m.gainDb)).toBeLessThan(0.08);
    }

    // Optional configurable LF contour works cleanly when calibrated params are explicitly supplied
    const pbCustomLf = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE, {
      headBumpFreqHz: 30,
      headBumpGainDb: 1.5,
      headBumpQ: 1.1,
      headBumpDipFreqHz: 60,
      headBumpDipGainDb: -1.0,
      headBumpDipQ: 1.2,
    });
    const m30 = measureGainAndPhase(
      (x) => pbCustomLf.processPlaybackSample(x),
      30,
      PROJECT_SAMPLE_RATE
    );
    pbCustomLf.reset();
    const m60 = measureGainAndPhase(
      (x) => pbCustomLf.processPlaybackSample(x),
      60,
      PROJECT_SAMPLE_RATE
    );
    expect(m30.gainDb).toBeGreaterThan(1.0);
    expect(m60.gainDb).toBeLessThan(-0.5);
  });

  it('7. Integración con WorkletProcessorCore y OfflineRenderer en múltiples tamaños de bloque (64 / 128 / 256 / 512)', () => {
    for (const blockSize of [64, 128, 256, 512]) {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'fostex-250');
      const inBuf = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      inBuf.fill(0.05);
      core.handleMessage({ type: 'play' });
      for (let b = 0; b < 10; b++) {
        expect(core.process([inBuf, inBuf, inBuf, inBuf], outL, outR, blockSize)).toBe(true);
      }
      for (let i = 0; i < blockSize; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
      }
    }

    // OfflineRenderer block-size invariance (64 vs 256) on fostex-250 kernel
    const renderBlockInvariant = (blockSize: number) => {
      const len = getCassettePhysicalLengthMetersForFormat('C-60', FOSTEX_250_CASSETTE_FORMAT);
      const tape = new SparseTapeMedium(
        len,
        FOSTEX_250_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE
      );
      for (let i = 0; i < 16000; i++) {
        tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 3000 * i) / PROJECT_SAMPLE_RATE));
      }
      const tr = new TransportEngine(
        len,
        FOSTEX_250_HARDWARE_CONFIG.transport,
        FOSTEX_250_CASSETTE_FORMAT,
        extractTransportControls(FOSTEX_250_HARDWARE_CONFIG.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, FOSTEX_250_HARDWARE_CONFIG);
      kernel.setFostexTrackRecStates(['safe', 'safe', 'safe', 'safe']);
      kernel.setChannelState(
        0,
        makeFostexChannel(1, { inputSelect: 'tape', busAssignGroup: '1-2', pan: -1, fader: 0.7 }),
        true
      );
      kernel.setMasterFader(0.7, true);
      tr.pressPlay();
      return renderKernelOffline({
        kernel,
        totalSamples: 14000,
        blockSize,
        useLineOut: true,
      });
    };

    const out64 = renderBlockInvariant(64);
    const out256 = renderBlockInvariant(256);
    let maxDiff = 0;
    for (let i = 8000; i < 14000; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(out64.left[i] - out256.left[i]));
    }
    expect(maxDiff).toBeLessThan(1e-5);
  });

  it('8. Rutas de AudioEngine (pre-impresión, referencia, importación, transferencia y bounce sobre SparseTapeMedium)', () => {
    const engine = new AudioEngine(undefined, { machineId: 'fostex-250' });
    engine.insertNewBlankCassette({
      label: 'Fostex 250 Head Print Roll',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    const sr = PROJECT_SAMPLE_RATE;
    const len = 16000;
    const hfSine = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      hfSine[i] = 0.25 * Math.sin((2 * Math.PI * 10000 * i) / sr);
    }

    // 8a. importFloat32ToTrack prints through Fostex250RecordHeadStage onto SparseTapeMedium
    engine.importFloat32ToTrack(0, hfSine, sr, '10kHz Fostex 250 Head Print', {
      replaceFullTrack: true,
    });
    const tape250 = engine.getTapeMedium();

    const stgRef = new MagneticTapeStage(sr, FOSTEX_250_HARDWARE_CONFIG.tapeStage, 0);
    stgRef.configure('tdk-sa', 0.5, 1.0);
    const encRef = new DolbyCEncoder(sr);
    let tapeOnlyEnergy = 0;
    let printedEnergy = 0;
    for (let i = 8000; i < len; i++) {
      const enc = encRef.processSample(hfSine[i] * NOMINAL_0VU_INTERNAL);
      const magNoHead = stgRef.processRecordSample(enc);
      const magWithHead = tape250.readSample(0, i);
      tapeOnlyEnergy += magNoHead * magNoHead;
      printedEnergy += magWithHead * magWithHead;
    }
    expect(printedEnergy).toBeGreaterThan(0);
    expect(printedEnergy).toBeLessThan(tapeOnlyEnergy);
    const diffDb = 10 * Math.log10(printedEnergy / tapeOnlyEnergy);
    expect(diffDb).toBeLessThan(-0.1);
    expect(diffDb).toBeGreaterThan(-0.6);

    // 8b. Bounce Track 1 -> Track 2 writes to SparseTapeMedium through Fostex250RecordHeadStage
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, {
      ...ch0,
      inputSelect: 'tape',
      busAssignGroup: '1-2',
      pan: 1,
      fader: 0.7,
    });
    engine.setMasterFader(0.7);
    const bounceRes = engine.bounceTracks([0], 1);
    expect(bounceRes.ok).toBe(true);
    let bounceEnergy = 0;
    for (let i = 8000; i < len; i++) {
      const s = tape250.readSample(1, i);
      bounceEnergy += s * s;
    }
    expect(bounceEnergy).toBeGreaterThan(0);

    // 8c. Permanent reference bundle & tape-to-tape transfer toward fostex-250
    const refBundle = engine.createPermanentReferenceCassetteBundle('fostex-250');
    expect(refBundle.state.recordedEqMicroseconds).toBe(70);
    expect(refBundle.chunks.length).toBeGreaterThan(0);

    const xferRes = engine.executeTapeTransfer('line-outs-direct', {
      targetMachineId: 'fostex-250',
      label: 'Transferencia Fostex 250 Head Test',
    });
    expect(xferRes.ok).toBe(true);
    expect(xferRes.bundle?.chunks.length).toBeGreaterThan(0);

    // 8d. Pre-printed demo cassette seeding path populates SparseTapeMedium cleanly
    const demoEngine = new AudioEngine(undefined, { machineId: 'fostex-250' });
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

  it('9. Ausencia de doble Dolby C y funcionamiento íntegro de bypass de servicio', () => {
    const len = getCassettePhysicalLengthMetersForFormat('C-60', FOSTEX_250_CASSETTE_FORMAT);
    const runLowLevel4kWithServiceBypass = (bypassDolbyC: boolean) => {
      const tape = new SparseTapeMedium(
        len,
        FOSTEX_250_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE
      );
      const tr = new TransportEngine(
        len,
        FOSTEX_250_HARDWARE_CONFIG.transport,
        FOSTEX_250_CASSETTE_FORMAT,
        extractTransportControls(FOSTEX_250_HARDWARE_CONFIG.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, FOSTEX_250_HARDWARE_CONFIG);
      kernel.setDolbyCServiceBypass(bypassDolbyC);
      kernel.setFostexTrackRecStates(['record', 'safe', 'safe', 'safe']);
      kernel.setChannelState(
        0,
        makeFostexChannel(1, { inputSelect: 'mic-line', busAssignGroup: '1-2', pan: -1, fader: 0.7 }),
        true
      );
      kernel.setMasterFader(0.7, true);
      tr.pressRecord();

      const nRec = 24000;
      const in0 = new Float32Array(nRec);
      const z = new Float32Array(nRec);
      for (let i = 0; i < nRec; i++) {
        in0[i] = 0.025 * Math.sin((2 * Math.PI * 4000 * i) / PROJECT_SAMPLE_RATE);
      }
      renderKernelOffline({ kernel, totalSamples: nRec, blockSize: 256, inputs: [in0, z, z, z] });

      let tapeSq = 0;
      for (let i = 10000; i < 20000; i++) {
        const s = tape.readSample(0, i);
        tapeSq += s * s;
      }
      return 10 * Math.log10(Math.max(1e-18, tapeSq / 10000));
    };

    const tapeLevelDolbyOnDb = runLowLevel4kWithServiceBypass(false);
    const tapeLevelDolbyBypassDb = runLowLevel4kWithServiceBypass(true);
    const boostDb = tapeLevelDolbyOnDb - tapeLevelDolbyBypassDb;

    // Single-stage Dolby C dual-stage HF boost (~10..21 dB), NOT doubled (~35+ dB)
    expect(boostDb).toBeGreaterThan(8.0);
    expect(boostDb).toBeLessThan(23.0);
  });

  it('10. Ausencia de doble ecualización de 70 µs (el cabezal no añade estantería de 2274 Hz sobre MagneticTapeStage)', () => {
    const pbHead = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const g1k = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 1000).gainDb;
    pbHead.reset();
    const g2274 = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 2274).gainDb;
    pbHead.reset();
    const g6000 = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 6000).gainDb;

    // Head-only difference between 2274 Hz and 6000 Hz is only tiny Wallace+core slope (< 0.3 dB), NOT a 70 µs shelf
    expect(Math.abs(g1k)).toBeLessThan(0.05);
    expect(Math.abs(g2274 - g6000)).toBeLessThan(0.35);

    // Compare isolated tape stage vs tape stage + head stages to confirm 70 µs lives solely in MagneticTapeStage
    const measureDeltaAt = (freqHz: number) => {
      const recHead = new Fostex250RecordHeadStage(PROJECT_SAMPLE_RATE);
      const pbHeadOnly = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const stgA = new MagneticTapeStage(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.tapeStage, 0);
      const stgB = new MagneticTapeStage(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.tapeStage, 0);
      const gTapeOnly = measureGainAndPhase(
        (x) => stgA.processPlaybackSample(stgA.processRecordSample(x), true),
        freqHz
      ).gainDb;
      const gWithHeads = measureGainAndPhase(
        (x) =>
          stgB.processPlaybackSample(
            pbHeadOnly.processPlaybackSample(recHead.processRecordSample(stgB.processRecordSample(x))),
            true
          ),
        freqHz
      ).gainDb;
      return gWithHeads - gTapeOnly;
    };

    expect(Math.abs(measureDeltaAt(1000))).toBeLessThan(0.1);
    expect(Math.abs(measureDeltaAt(2274))).toBeLessThan(0.15);
  });

  it('11. Equivalencia escalar / bloque (< 1e-12) en Fostex250RecordHeadStage y Fostex250PlaybackHeadStage (44.1 / 48 / 96 kHz)', () => {
    for (const sr of [44100, 48000, 96000]) {
      const N = 512;
      const input = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        input[i] =
          0.07 * Math.sin((2 * Math.PI * 5200 * i) / sr) +
          0.02 * Math.cos((2 * Math.PI * 11400 * i) / sr);
      }

      // Record stage steady & dynamic transition
      const recScalar = new Fostex250RecordHeadStage(sr);
      const recBlock = new Fostex250RecordHeadStage(sr);
      const recSOut = new Float64Array(N);
      const recBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);
      }

      recScalar.updateDynamicHeadGeometry(0.84, 0.078, 0.18, false);
      recBlock.updateDynamicHeadGeometry(0.84, 0.078, 0.18, false);
      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);
      }

      // Playback stage steady & dynamic transition
      const pbScalar = new Fostex250PlaybackHeadStage(sr);
      const pbBlock = new Fostex250PlaybackHeadStage(sr);
      const pbSOut = new Float64Array(N);
      const pbBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);
      }

      pbScalar.updateDynamicHeadGeometry(0.88, 0.082, 0.14, false, 1.75);
      pbBlock.updateDynamicHeadGeometry(0.88, 0.082, 0.14, false, 1.75);
      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);
      }
    }
  });

  it('12. Cero asignaciones de heap en tiempo real (estados preasignados en etapas de cabezal y kernel)', () => {
    const recHead = new Fostex250RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new Fostex250PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const buf = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      buf[i] = 0.06 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    }

    const OrigFloat32 = globalThis.Float32Array;
    const OrigFloat64 = globalThis.Float64Array;
    const OrigArray = globalThis.Array;
    let typedAllocCount = 0;

    // Intercept typed-array allocations during hot DSP block calls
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
        recHead.updateDynamicHeadGeometry(1.0, 0.09525, 0, false);
        recHead.processRecordBlockInPlace(buf, 256);
        pbHead.updateDynamicHeadGeometry(1.0, 0.09525, 0, false, 0);
        pbHead.processPlaybackBlock(buf, 256);
      }
      expect(typedAllocCount).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).Float32Array = OrigFloat32;
      (globalThis as Record<string, unknown>).Float64Array = OrigFloat64;
      (globalThis as Record<string, unknown>).Array = OrigArray;
    }

    // Kernel-level steady-state processing without typed array heap allocations
    const len250 = getCassettePhysicalLengthMetersForFormat('C-60', FOSTEX_250_CASSETTE_FORMAT);
    const tape = new SparseTapeMedium(
      len250,
      FOSTEX_250_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const tr = new TransportEngine(
      len250,
      FOSTEX_250_HARDWARE_CONFIG.transport,
      FOSTEX_250_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_250_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, FOSTEX_250_HARDWARE_CONFIG);
    const inBufs = [
      new Float32Array(128),
      new Float32Array(128),
      new Float32Array(128),
      new Float32Array(128),
    ];
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    tr.pressPlay();
    // Warm up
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

  it('13. Aislamiento estricto y regresión cero en los otros 7 modelos (no instancian ni activan Fostex250HeadStage)', () => {
    const otherMachines: readonly MachineId[] = [
      'teac-144',
      'tascam-244',
      'tascam-246',
      'yamaha-mt44',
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
        expect(kernel.getFostex250RecordHeadStage(ch)).toBeNull();
        expect(kernel.getFostex250PlaybackHeadStage(ch)).toBeNull();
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
      if (machineId === 'yamaha-mt44' && ext?.['yamaha-mt44']) {
        kernel.applyYamahaMt44Extension(ext['yamaha-mt44']);
      } else if (machineId === 'clarion-5500' && ext?.['clarion-5500']) {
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
