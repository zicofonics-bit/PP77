import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassettePhysicalLengthMetersForFormat,
  TEAC_144_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import {
  TEAC_144_HEAD_60574550_PROFILE,
  Teac144PlaybackHeadStage,
  Teac144RecordHeadStage,
} from '../../dsp/heads/Teac144Head60574550';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { TEAC_144_CONFIG, TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState, createInitialSessionForMachine } from '../../session/Session';

function makeTeacChannel(
  id: 1 | 2 | 3 | 4,
  overrides: Partial<ChannelMixerState> = {}
): ChannelMixerState {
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

/**
 * Measures steady-state magnitude (in dB) and phase shift (in degrees, wrapped to [-180, 0])
 * using quadrature DFT correlation at exact frequency `freqHz`.
 */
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
      // Correlate against complex basis exp(-j*w*i): sin(w*i) = (e^{jwi} - e^{-jwi}) / (2j)
      // For y = A * amp * sin(w*i + phi), projecting onto sin & cos gives exact gain & phase
      re += y * Math.sin(w * i);
      im += y * Math.cos(w * i);
    }
  }

  const rmsIn = Math.sqrt(inSq / measureSamples);
  const rmsOut = Math.sqrt(outSq / measureSamples);
  const gainDb = 20 * Math.log10(Math.max(1e-12, rmsOut) / Math.max(1e-12, rmsIn));
  const phaseRad = Math.atan2(im, re); // y = A*cos(phi)*sin(wt) + A*sin(phi)*cos(wt)
  let phaseDeg = (phaseRad * 180) / Math.PI;
  if (phaseDeg > 0.5) phaseDeg -= 360;
  return { gainDb, phaseDeg, peakOut, rmsIn, rmsOut };
}

describe('C.A.S.E. Etapa 2: Cabezal TEAC 144 (P/N 60574550) aislado e integrado', () => {
  it('1. Perfil P/N 60574550 honesto: hechos VERIFIED vs APPROXIMATION vs PENDING sin inventar geometria/inductancia', () => {
    expect(TEAC_144_HEAD_60574550_PROFILE.partNumber.value).toBe('60574550');
    expect(TEAC_144_HEAD_60574550_PROFILE.partNumber.certainty).toBe('VERIFIED');
    expect(TEAC_144_HEAD_60574550_PROFILE.nominalSpeedMetersPerSec.value).toBe(0.09525);
    expect(TEAC_144_HEAD_60574550_PROFILE.nominalSpeedMetersPerSec.certainty).toBe('VERIFIED');
    expect(TEAC_144_HEAD_60574550_PROFILE.tapeEqMicroseconds.value).toBe(70);
    expect(TEAC_144_HEAD_60574550_PROFILE.tapeEqMicroseconds.certainty).toBe('VERIFIED');

    // Undocumented electrical/physical dimensions must remain null + PENDING
    expect(TEAC_144_HEAD_60574550_PROFILE.documentedGapLengthMeters.value).toBeNull();
    expect(TEAC_144_HEAD_60574550_PROFILE.documentedGapLengthMeters.certainty).toBe('PENDING');
    expect(TEAC_144_HEAD_60574550_PROFILE.coilInductanceHenries.value).toBeNull();
    expect(TEAC_144_HEAD_60574550_PROFILE.coilInductanceHenries.certainty).toBe('PENDING');
    expect(TEAC_144_HEAD_60574550_PROFILE.dcResistanceOhms.value).toBeNull();
    expect(TEAC_144_HEAD_60574550_PROFILE.dcResistanceOhms.certainty).toBe('PENDING');
    expect(TEAC_144_HEAD_60574550_PROFILE.parasiticSelfResonanceHz.value).toBeNull();
    expect(TEAC_144_HEAD_60574550_PROFILE.parasiticSelfResonanceHz.certainty).toBe('PENDING');
    expect(TEAC_144_HEAD_60574550_PROFILE.corePermeabilityRelative.value).toBeNull();
    expect(TEAC_144_HEAD_60574550_PROFILE.corePermeabilityRelative.certainty).toBe('PENDING');
    expect(TEAC_144_HEAD_60574550_PROFILE.biasOscillatorFrequencyHz.value).toBeNull();
    expect(TEAC_144_HEAD_60574550_PROFILE.biasOscillatorFrequencyHz.certainty).toBe('PENDING');

    // Config integration preserves existing 70 µs EQ and TapeProfiles untouched
    expect(TEAC_144_CONFIG.heads.partNumber.value).toBe('60574550');
    expect(TEAC_144_CONFIG.heads.effectiveGapMeters.certainty).toBe('APPROXIMATION');
    expect(TEAC_144_CONFIG.tapeStage.playbackEqCornerHz.value).toBe(2274);
    expect(TEAC_144_CONFIG.tapeStage.playbackEqCornerHz.certainty).toBe('VERIFIED');
    expect(TEAC_144_CONFIG.tapeStage.playbackEqShelfDb.value).toBe(-1.8);
    expect(TAPE_PROFILES['tdk-sa'].mol315HzOver0VuDb.value).toBe(4.5);
    expect(TAPE_PROFILES['tdk-sa'].sol10kHzOver0VuDb.value).toBe(-3.5);
  });

  it('2. Teac144RecordHeadStage aislado: nivel 1 kHz / 0 VU, respuesta sin resonancias, fase causal y equivalencia escalar/bloque', () => {
    const freqs = [100, 1000, 5000, 10000, 12500, 15000];
    const gains: number[] = [];
    const phases: number[] = [];

    for (const f of freqs) {
      const recHead = new Teac144RecordHeadStage(PROJECT_SAMPLE_RATE);
      const m = measureGainAndPhase((x) => recHead.processRecordSample(x), f, PROJECT_SAMPLE_RATE);
      gains.push(m.gainDb);
      phases.push(m.phaseDeg);
      expect(Number.isFinite(m.gainDb)).toBe(true);
      expect(m.peakOut).toBeLessThanOrEqual(NOMINAL_0VU_INTERNAL * 1.001);
      // Zero artificial boosts or resonances
      expect(m.gainDb).toBeLessThanOrEqual(0.01);
    }

    // 1 kHz / 0 VU unity preservation (< 0.02 dB)
    expect(Math.abs(gains[1])).toBeLessThan(0.02);
    // Conservative HF attenuation at 10 kHz (not dark/arbitrary)
    expect(gains[3]).toBeLessThan(-0.15);
    expect(gains[3]).toBeGreaterThan(-0.8);
    // Monotonically decreasing magnitude & monotonic causal phase lag with frequency
    for (let i = 1; i < freqs.length; i++) {
      expect(gains[i]).toBeLessThanOrEqual(gains[i - 1] + 1e-4);
      expect(phases[i]).toBeLessThan(phases[i - 1]);
    }

    // Scalar vs block equivalence across steady state AND dynamic geometry transition across sample rates
    for (const sr of [44100, 48000, 96000]) {
      const scalar = new Teac144RecordHeadStage(sr);
      const block = new Teac144RecordHeadStage(sr);
      const N = 512;
      const input = new Float64Array(N);
      const scalarOut = new Float64Array(N);
      const blockOut = new Float64Array(N);

      for (let i = 0; i < N; i++) {
        input[i] = 0.08 * Math.sin((2 * Math.PI * 6500 * i) / sr);
      }

      // First block: steady nominal state
      for (let i = 0; i < N; i++) {
        scalarOut[i] = scalar.processRecordSample(input[i]);
      }
      block.processRecordBlock(input, blockOut, N);

      let maxSteadyDiff = 0;
      for (let i = 0; i < N; i++) {
        maxSteadyDiff = Math.max(maxSteadyDiff, Math.abs(scalarOut[i] - blockOut[i]));
      }
      expect(maxSteadyDiff).toBeLessThan(1e-12);

      // Second block: trigger dynamic velocity/spacing transition mid-stream
      scalar.updateDynamicHeadGeometry(0.85, 0.075, 0.2, false);
      block.updateDynamicHeadGeometry(0.85, 0.075, 0.2, false);

      for (let i = 0; i < N; i++) {
        scalarOut[i] = scalar.processRecordSample(input[i]);
      }
      block.processRecordBlock(input, blockOut, N);

      let maxTransDiff = 0;
      for (let i = 0; i < N; i++) {
        maxTransDiff = Math.max(maxTransDiff, Math.abs(scalarOut[i] - blockOut[i]));
      }
      expect(maxTransDiff).toBeLessThan(1e-12);
    }

    // Speed/contact drop decreases HF cutoff proportionally
    const speedHead = new Teac144RecordHeadStage(PROJECT_SAMPLE_RATE);
    const nomCorner = speedHead.getEffectiveRecordCornerHz();
    speedHead.updateDynamicHeadGeometry(1.0, 0.09525 * 0.85, 0, true);
    expect(speedHead.getEffectiveRecordCornerHz()).toBeLessThan(nomCorner);
  });

  it('3. Teac144PlaybackHeadStage aislado: head bump, perdida Wallace/nucleo, azimut dinamico, sin EQ 70 us y equivalencia escalar/bloque', () => {
    const pbRef = new Teac144PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    expect(pbRef.getEffectiveGapCutoffHz()).toBeCloseTo(
      (0.443 * 0.09525) / TEAC_144_HEAD_60574550_PROFILE.effectiveGapMeters.value,
      1
    );

    const freqs = [58, 1000, 2274, 6000, 10000, 15000, 19180];
    const gains: Record<number, number> = {};
    const phases: Record<number, number> = {};

    for (const f of freqs) {
      const h = new Teac144PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const m = measureGainAndPhase((x) => h.processPlaybackSample(x), f, PROJECT_SAMPLE_RATE);
      gains[f] = m.gainDb;
      phases[f] = m.phaseDeg;
      expect(Number.isFinite(m.gainDb)).toBe(true);
      expect(m.peakOut).toBeLessThan(NOMINAL_0VU_INTERNAL * 1.25);
    }

    // Head bump near 58 Hz (~+1.4 dB), 1 kHz / 0 VU preserved near unity
    expect(gains[58]).toBeGreaterThan(1.0);
    expect(gains[58]).toBeLessThan(1.7);
    expect(Math.abs(gains[1000])).toBeLessThan(0.05);

    // Explicitly NO 70 µs EQ inside Playback Head: 2274 Hz -> 6000 Hz drop is tiny (< 0.25 dB),
    // NOT a -1.8 dB 70 µs de-emphasis shelf
    expect(Math.abs(gains[2274] - gains[6000])).toBeLessThan(0.25);

    // Wallace gap + conservative core loss drops smoothly toward ~ -3 dB.. -4 dB at 19.18 kHz
    expect(gains[10000]).toBeLessThan(gains[1000]);
    expect(gains[15000]).toBeLessThan(gains[10000]);
    expect(gains[19180]).toBeLessThan(-2.5);
    expect(gains[19180]).toBeGreaterThan(-5.0);

    // Monotonic phase lag in HF band (6 kHz -> 10 kHz -> 15 kHz)
    expect(phases[10000]).toBeLessThan(phases[6000]);
    expect(phases[15000]).toBeLessThan(phases[10000]);

    // Impulse stability: no NaN/ringing explosion (wait >58 Hz bump decay)
    const impHead = new Teac144PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    let maxAbsImp = 0;
    let tailEnergy = 0;
    for (let i = 0; i < 6144; i++) {
      const y = impHead.processPlaybackSample(i === 0 ? 1.0 : 0.0);
      expect(Number.isFinite(y)).toBe(true);
      maxAbsImp = Math.max(maxAbsImp, Math.abs(y));
      if (i > 4096) tailEnergy += y * y;
    }
    expect(maxAbsImp).toBeLessThan(1.2);
    expect(tailEnergy).toBeLessThan(1e-6);

    // Dynamic azimuth & spacing loss attenuates HF cleanly
    const pbClean = new Teac144PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const pbAz = new Teac144PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    pbAz.updateDynamicHeadGeometry(1.0, 0.09525, 0.25, true, 3.0);
    const mClean = measureGainAndPhase((x) => pbClean.processPlaybackSample(x), 10000);
    const mDegraded = measureGainAndPhase((x) => pbAz.processPlaybackSample(x), 10000);
    expect(mDegraded.gainDb).toBeLessThan(mClean.gainDb - 2.0);

    // Scalar vs block equivalence including mid-stream dynamic geometry transition
    for (const sr of [44100, 48000]) {
      const sHead = new Teac144PlaybackHeadStage(sr);
      const bHead = new Teac144PlaybackHeadStage(sr);
      const N = 512;
      const src = new Float64Array(N);
      const sOut = new Float64Array(N);
      const bOut = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        src[i] = 0.07 * Math.sin((2 * Math.PI * 5500 * i) / sr);
      }

      for (let i = 0; i < N; i++) sOut[i] = sHead.processPlaybackSample(src[i]);
      bOut.set(src);
      bHead.processPlaybackBlock(bOut, N);

      let maxDiffSteady = 0;
      for (let i = 0; i < N; i++) {
        maxDiffSteady = Math.max(maxDiffSteady, Math.abs(sOut[i] - bOut[i]));
      }
      expect(maxDiffSteady).toBeLessThan(1e-12);

      sHead.updateDynamicHeadGeometry(0.9, 0.088, 0.15, false, 1.5);
      bHead.updateDynamicHeadGeometry(0.9, 0.088, 0.15, false, 1.5);
      for (let i = 0; i < N; i++) sOut[i] = sHead.processPlaybackSample(src[i]);
      bOut.set(src);
      bHead.processPlaybackBlock(bOut, N);

      let maxDiffTrans = 0;
      for (let i = 0; i < N; i++) {
        maxDiffTrans = Math.max(maxDiffTrans, Math.abs(sOut[i] - bOut[i]));
      }
      expect(maxDiffTrans).toBeLessThan(1e-12);
    }
  });

  it('4. Cadena completa Grabacion -> Cinta -> Reproduccion: sin doble EQ 70 us, nivel 1 kHz/0 VU, OfflineRenderer y Worklet invariantes por bloque', () => {
    const len144 = getCassettePhysicalLengthMetersForFormat('C-60', TEAC_144_CASSETTE_FORMAT);

    // 4a. Check NO double 70 µs EQ across isolated PlaybackHead vs MagneticTapeStage vs Full Head+Tape
    const runIsolatedChainGain = (freqHz: number, includeHeads: boolean) => {
      const recHead = new Teac144RecordHeadStage(PROJECT_SAMPLE_RATE);
      const tapeStg = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TEAC_144_HARDWARE_CONFIG.tapeStage, 0);
      const pbHead = new Teac144PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const m = measureGainAndPhase((x) => {
        const toTape = includeHeads
          ? recHead.processRecordSample(tapeStg.processRecordSample(x))
          : tapeStg.processRecordSample(x);
        const fromTape = tapeStg.processPlaybackSample(toTape, true);
        return includeHeads ? pbHead.processPlaybackSample(fromTape) : fromTape;
      }, freqHz);
      return m.gainDb;
    };

    const g1kTapeOnly = runIsolatedChainGain(1000, false);
    const g1kWithHeads = runIsolatedChainGain(1000, true);
    const g10kTapeOnly = runIsolatedChainGain(10000, false);
    const g10kWithHeads = runIsolatedChainGain(10000, true);

    // 1 kHz / 0 VU level conservation (< 0.15 dB difference with vs without heads)
    expect(Math.abs(g1kWithHeads - g1kTapeOnly)).toBeLessThan(0.15);
    // At 10 kHz, separating P/N 60574550 adds ONLY conservative head/Wallace loss (~ -0.6 to -0.8 dB),
    // NOT a second -1.8 dB 70 µs shelf!
    const headOnlyDelta10k = g10kWithHeads - g10kTapeOnly;
    expect(headOnlyDelta10k).toBeLessThan(-0.4);
    expect(headOnlyDelta10k).toBeGreaterThan(-1.1);

    // 4b. Full Tascam244DspKernel Record -> SparseTapeMedium -> Playback + OfflineRenderer + block-size invariance
    const runFullRecordAndPlayback = (blockSize: number, freqHz: number) => {
      const tape = new SparseTapeMedium(
        len144,
        TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE
      );
      const tr = new TransportEngine(len144, TEAC_144_HARDWARE_CONFIG.transport, TEAC_144_CASSETTE_FORMAT, {
        hasZeroReturn: false,
      });
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, TEAC_144_HARDWARE_CONFIG);
      expect(kernel.getTeac144RecordHeadStage(0)).toBeInstanceOf(Teac144RecordHeadStage);
      expect(kernel.getTeac144PlaybackHeadStage(0)).toBeInstanceOf(Teac144PlaybackHeadStage);
      kernel.setUniversalRoutingConfig(
        createDefaultUniversalRoutingConfig(TEAC_144_HARDWARE_CONFIG.capabilities),
        true
      );

      // Record channel 1 -> Bus L -> Track 1 at 0 VU nominal (input = 0.25 audio -> 0.1 internal)
      kernel.setChannelState(
        0,
        makeTeacChannel(1, {
          inputSelect: 'mic-line',
          trimDb: 0,
          fader: 0.7,
          pan: -1,
          busLAssign: 1,
          recArmed: true,
        }),
        true
      );
      kernel.setMasterFader(0.7, true);
      tr.pressRecord();

      const totalRec = 28000;
      const in0 = new Float32Array(totalRec);
      const zero = new Float32Array(totalRec);
      for (let i = 0; i < totalRec; i++) {
        in0[i] = 0.25 * Math.sin((2 * Math.PI * freqHz * i) / PROJECT_SAMPLE_RATE);
      }
      renderKernelOffline({
        kernel,
        totalSamples: totalRec,
        blockSize,
        inputs: [in0, zero, zero, zero],
      });

      // Rewind to start & play back Track 1 at unity LINE OUT
      tr.restoreSnapshot({
        ...tr.getSnapshot(),
        state: 'STOP',
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
      });
      kernel.resetAllDspStates();
      kernel.setChannelState(
        0,
        makeTeacChannel(1, {
          inputSelect: 'tape',
          fader: 0.7,
          pan: -1,
          busLAssign: 'off',
          recArmed: false,
        }),
        true
      );
      tr.pressPlay();

      const pbRes = renderKernelOffline({
        kernel,
        totalSamples: 24000,
        blockSize,
        useLineOut: true,
      });
      return pbRes.left;
    };

    const pb1k_256 = runFullRecordAndPlayback(256, 1000);
    const pb1k_128 = runFullRecordAndPlayback(128, 1000);
    const pb10k_256 = runFullRecordAndPlayback(256, 10000);

    // Block size invariance across 128 vs 256 (after capstan settle)
    let maxBlockDiff = 0;
    for (let i = 18000; i < pb1k_256.length; i++) {
      maxBlockDiff = Math.max(maxBlockDiff, Math.abs(pb1k_256[i] - pb1k_128[i]));
    }
    expect(maxBlockDiff).toBeLessThan(1e-4);

    // 1 kHz / 0 VU round-trip RMS level preserved cleanly without clipping
    const rms = (buf: Float32Array, start: number) => {
      let acc = 0;
      let peak = 0;
      for (let i = start; i < buf.length; i++) {
        const v = buf[i];
        expect(Number.isFinite(v)).toBe(true);
        peak = Math.max(peak, Math.abs(v));
        acc += v * v;
      }
      return { rms: Math.sqrt(acc / (buf.length - start)), peak };
    };
    const stats1k = rms(pb1k_256, 18000);
    const stats10k = rms(pb10k_256, 18000);
    expect(stats1k.rms).toBeGreaterThan(0.03);
    expect(stats1k.peak).toBeLessThan(0.95); // No clipping
    expect(stats10k.rms).toBeGreaterThan(0.008);
    expect(stats10k.rms).toBeLessThan(stats1k.rms);

    // 4c. WorkletProcessorCore executes TEAC 144 kernel seamlessly without errors across block sizes 64..512
    for (const blockSize of [64, 128, 256, 512]) {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'teac-144');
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
  }, 30000);

  it('5. AudioEngine rutas de pre-impresion e importacion en TEAC 144 atraviesan Teac144RecordHeadStage', () => {
    const engine144 = new AudioEngine(undefined, { machineId: 'teac-144' });
    const sr = PROJECT_SAMPLE_RATE;
    const len = 16000;
    const hfSine = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      hfSine[i] = 0.25 * Math.sin((2 * Math.PI * 10000 * i) / sr);
    }

    // Import 10 kHz tone onto Track 1 through AudioEngine TEAC 144 print path
    engine144.importFloat32ToTrack(0, hfSine, sr, '10kHz Head Print Check', {
      replaceFullTrack: true,
    });
    const tape144 = engine144.getTapeMedium();

    // Reference without Teac144RecordHeadStage (just DolbyB + MagneticTapeStage) to confirm head attenuation is present
    const stgRef = new MagneticTapeStage(sr, TEAC_144_HARDWARE_CONFIG.tapeStage, 0);
    const encRef = engine144['createActiveRecordNrEncoder'](0)!;
    let tapeOnlyEnergy = 0;
    let printedEnergy = 0;
    for (let i = 8000; i < len; i++) {
      const enc = encRef.processSample(hfSine[i] * NOMINAL_0VU_INTERNAL);
      const magNoHead = stgRef.processRecordSample(enc);
      const magWithHead = tape144.readSample(0, i);
      tapeOnlyEnergy += magNoHead * magNoHead;
      printedEnergy += magWithHead * magWithHead;
    }

    expect(printedEnergy).toBeGreaterThan(0);
    // Conservative record head core loss attenuates 10 kHz slightly compared to tape stage alone
    expect(printedEnergy).toBeLessThan(tapeOnlyEnergy);
    const diffDb = 10 * Math.log10(printedEnergy / tapeOnlyEnergy);
    expect(diffDb).toBeLessThan(-0.15);
    expect(diffDb).toBeGreaterThan(-0.7);

    // Permanent reference bundle for teac-144 builds cleanly
    const refBundle = engine144.createPermanentReferenceCassetteBundle('teac-144');
    expect(refBundle.state.recordedEqMicroseconds).toBe(70);
    expect(refBundle.chunks.length).toBeGreaterThan(0);

    engine144.dispose();
  }, 30000);

  it('6. Aislamiento estricto y regresion cero en los 7 modelos restantes', () => {
    const otherMachines: readonly MachineId[] = [
      'tascam-244',
      'tascam-246',
      'yamaha-mt44',
      'clarion-5500',
      'fostex-x15',
      'cutec-mr402',
      'fostex-250',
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
        id: `test-${machineId}`,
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

      // Must NOT allocate or activate TEAC 144 head stages on any other machine
      for (let ch = 0; ch < 4; ch++) {
        expect(kernel.getTeac144RecordHeadStage(ch)).toBeNull();
        expect(kernel.getTeac144PlaybackHeadStage(ch)).toBeNull();
      }

      // Verify nominal playback renders cleanly with zero NaN and zero regression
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
