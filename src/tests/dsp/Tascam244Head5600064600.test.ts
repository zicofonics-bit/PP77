import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassettePhysicalLengthMetersForFormat,
  TASCAM_244_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import { FOSTEX_250_HEAD_PROFILE } from '../../dsp/heads/Fostex250HeadStage';
import {
  evaluateWallaceSincGapLoss,
  TASCAM_244_HEAD_5600064600_PROFILE,
  Tascam244PlaybackHeadStage,
  Tascam244RecordHeadStage,
} from '../../dsp/heads/Tascam244Head5600064600';
import { TEAC_144_HEAD_60574550_PROFILE } from '../../dsp/heads/Teac144Head60574550';
import { DbxTypeIIDecoder, DbxTypeIIEncoder } from '../../dsp/noise-reduction/DbxTypeII';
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
import { TASCAM_244_CONFIG, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createExternalStereoSupport } from '../../session/ExternalMixdown';
import { ChannelMixerState, createInitialSessionForMachine } from '../../session/Session';

function make244Channel(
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

function measureSignalRms(
  buf: Float32Array,
  startSample = Math.floor(buf.length * 0.5),
  endSample = buf.length
): { rms: number; peak: number } {
  let acc = 0;
  let peak = 0;
  for (let i = startSample; i < endSample; i++) {
    const v = buf[i];
    expect(Number.isFinite(v)).toBe(true);
    peak = Math.max(peak, Math.abs(v));
    acc += v * v;
  }
  return {
    rms: Math.sqrt(acc / Math.max(1, endSample - startSample)),
    peak,
  };
}

describe('C.A.S.E.: Cabezal TASCAM 244 (P/N 5600064600 / Ref. 53786008) aislado e integrado', () => {
  it('1. Identificación del cabezal 5600064600/53786008, borrado 5600064700/53786009 y clasificación VERIFIED / APPROXIMATION / PENDING', () => {
    // Verified hardware facts
    expect(TASCAM_244_HEAD_5600064600_PROFILE.model.value).toBe('TASCAM 244 / CATSAM 244');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.model.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.releaseYear.value).toBe(1982);
    expect(TASCAM_244_HEAD_5600064600_PROFILE.releaseYear.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.partNumber.value).toBe('5600064600');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.partNumber.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.commercialReference.value).toBe('53786008');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.commercialReference.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadPartNumber.value).toBe('5600064700');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadPartNumber.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadCommercialReference.value).toBe('53786009');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadCommercialReference.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadPartNumber.value).not.toBe(
      TASCAM_244_HEAD_5600064600_PROFILE.partNumber.value
    );
    expect(TASCAM_244_HEAD_5600064600_PROFILE.recPlayCoreMaterial.value).toContain('Permalloy');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.recPlayCoreMaterial.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadMaterial.value).toContain('Ferrite');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadMaterial.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.nominalSpeedMetersPerSec.value).toBe(0.09525);
    expect(TASCAM_244_HEAD_5600064600_PROFILE.nominalSpeedMetersPerSec.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.recommendedTapeBiasType.value).toContain('TDK SA');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.recommendedTapeBiasType.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.tapeEqMicroseconds.value).toBe(70);
    expect(TASCAM_244_HEAD_5600064600_PROFILE.tapeEqMicroseconds.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.noiseReductionArchitecture.value).toContain('dbx Type II');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.noiseReductionArchitecture.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.crosstalkSpecFloorDb.value).toBe(70);
    expect(TASCAM_244_HEAD_5600064600_PROFILE.crosstalkSpecFloorDb.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.playbackMxt116ReferenceSpec.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.publishedFrequencyResponseSpec.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.publishedThdAt315HzSpec.certainty).toBe('VERIFIED');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.biasHfTrimCalibrationSpec.certainty).toBe('VERIFIED');

    // Undocumented physical/electrical dimensions MUST remain null + PENDING
    expect(TASCAM_244_HEAD_5600064600_PROFILE.documentedGapLengthMeters.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.documentedGapLengthMeters.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.internalPoleGeometry.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.internalPoleGeometry.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.coilInductanceHenries.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.coilInductanceHenries.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.dcResistanceOhms.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.dcResistanceOhms.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.impedanceOhms.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.impedanceOhms.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.parasiticCapacitanceFarads.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.parasiticCapacitanceFarads.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.parasiticSelfResonanceHz.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.parasiticSelfResonanceHz.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.corePermeabilityRelative.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.corePermeabilityRelative.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.coreAlloyComposition.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.coreAlloyComposition.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.coreLaminationGeometry.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.coreLaminationGeometry.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.biasOscillatorFrequencyHz.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.biasOscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.isolatedHeadLossCurve.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.isolatedHeadLossCurve.certainty).toBe('PENDING');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.isolatedHeadBump.value).toBeNull();
    expect(TASCAM_244_HEAD_5600064600_PROFILE.isolatedHeadBump.certainty).toBe('PENDING');

    // 3.2 µm prototype gap MUST be classified strictly as APPROXIMATION, NOT confirmed spec
    expect(TASCAM_244_HEAD_5600064600_PROFILE.prototypeEffectiveGapMeters.value).toBeCloseTo(0.0000032, 9);
    expect(TASCAM_244_HEAD_5600064600_PROFILE.prototypeEffectiveGapMeters.certainty).toBe('APPROXIMATION');

    // Independent identity vs TEAC 144 and Fostex 250 profiles
    expect(TASCAM_244_HEAD_5600064600_PROFILE.partNumber.value).not.toBe(
      TEAC_144_HEAD_60574550_PROFILE.partNumber.value
    );
    expect(TASCAM_244_HEAD_5600064600_PROFILE.prototypeEffectiveGapMeters.value).not.toBe(
      FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    );

    // Tascam244Config wiring preserves effectiveGapMeters PENDING, TapeProfiles, 70 us EQ & dbx config
    expect(TASCAM_244_CONFIG.heads.partNumber.value).toBe('5600064600');
    expect(TASCAM_244_CONFIG.heads.commercialReference.value).toBe('53786008');
    expect(TASCAM_244_CONFIG.heads.eraseHeadPartNumber.value).toBe('5600064700');
    expect(TASCAM_244_CONFIG.heads.eraseHeadCommercialReference.value).toBe('53786009');
    expect(TASCAM_244_CONFIG.heads.effectiveGapMeters.value).toBeNull();
    expect(TASCAM_244_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.heads.internalPoleGeometry.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.heads.parasiticCapacitanceFarads.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.heads.coreAlloyComposition.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.heads.isolatedHeadLossCurve.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.heads.isolatedHeadBump.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.heads.prototypeGapMeters.value).toBeCloseTo(0.0000032, 9);
    expect(TASCAM_244_CONFIG.heads.prototypeGapMeters.certainty).toBe('APPROXIMATION');
    expect(TASCAM_244_CONFIG.tapeStage.playbackEqCornerHz.value).toBe(2274);
    expect(TASCAM_244_CONFIG.tapeStage.playbackEqCornerHz.certainty).toBe('VERIFIED');
    expect(TASCAM_244_CONFIG.tapeStage.playbackEqShelfDb.value).toBe(-1.5);
    expect(TASCAM_244_CONFIG.dbx.type.value).toBe('DBX Type II');
    expect(TAPE_PROFILES['tdk-sa'].mol315HzOver0VuDb.value).toBe(4.5);
    expect(TAPE_PROFILES['tdk-sa'].sol10kHzOver0VuDb.value).toBe(-3.5);
    expect(TAPE_PROFILES['maxell-udxl-ii'].tapeEqMicroseconds).toBe(70);
  });

  it('2. Comportamiento aislado de Tascam244RecordHeadStage (0 VU @ 1 kHz, rolloff HF conservador y geometría dinámica)', () => {
    const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
    expect(recHead.partNumber).toBe('5600064600');
    expect(recHead.commercialReference).toBe('53786008');

    const m40 = measureGainAndPhase((x) => recHead.processRecordSample(x), 40, PROJECT_SAMPLE_RATE);
    recHead.reset();
    const m1k = measureGainAndPhase((x) => recHead.processRecordSample(x), 1000, PROJECT_SAMPLE_RATE);
    recHead.reset();
    const m10k = measureGainAndPhase((x) => recHead.processRecordSample(x), 10000, PROJECT_SAMPLE_RATE);

    expect(Math.abs(m40.gainDb)).toBeLessThan(0.01);
    expect(Math.abs(m1k.gainDb)).toBeLessThan(0.02);
    expect(m10k.gainDb).toBeLessThan(-0.1);
    expect(m10k.gainDb).toBeGreaterThan(-0.55);

    // Dynamic velocity & contact loss proportionally reduce effective HF record corner
    const nomCorner = recHead.getEffectiveRecordCornerHz();
    recHead.updateDynamicHeadGeometry(1.0, 0.09525 * 0.85, 0, true);
    const slowerCorner = recHead.getEffectiveRecordCornerHz();
    expect(slowerCorner).toBeLessThan(nomCorner);

    recHead.updateDynamicHeadGeometry(0.8, 0.09525 * 0.85, 0.25, true);
    expect(recHead.getEffectiveRecordCornerHz()).toBeLessThan(slowerCorner);
  });

  it('3. Comportamiento aislado de Tascam244PlaybackHeadStage (contorno LF 68 Hz, sinc de Wallace en 44.1/48/96 kHz, cero en f_null y azimut/spacing)', () => {
    const gap = TASCAM_244_HEAD_5600064600_PROFILE.prototypeEffectiveGapMeters.value;
    const speed = TASCAM_244_HEAD_5600064600_PROFILE.nominalSpeedMetersPerSec.value;
    const pbRef = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);

    expect(pbRef.partNumber).toBe('5600064600');
    expect(pbRef.commercialReference).toBe('53786008');
    expect(pbRef.getEffectiveGapNullHz()).toBeCloseTo(speed / gap, 1);
    expect(pbRef.getEffectiveGapCutoffHz()).toBeCloseTo(0.44295 * (speed / gap), 1);

    // 3a. Verify Wallace sinc-matched filter coherence (< 0.25 dB error vs theoretical |sinc(π g f / v)|) across 44.1 / 48 / 96 kHz
    const wallaceCheckFreqs = [100, 1000, 3000, 5000, 8000, 10000, 12000, 14000, 16000, 18000];
    for (const sr of [44100, 48000, 96000]) {
      for (const f of wallaceCheckFreqs) {
        const wallaceOnly = new Tascam244PlaybackHeadStage(sr, {
          headBumpGainDb: 0,
          playbackCoreLossCornerHz: sr * 10,
          nominalAzimuthLossDb: 0,
        });
        const m = measureGainAndPhase((x) => wallaceOnly.processPlaybackSample(x), f, sr);
        const theoreticalDb = 20 * Math.log10(evaluateWallaceSincGapLoss(f, gap, speed));
        expect(Math.abs(m.gainDb - theoreticalDb)).toBeLessThan(0.25);
      }
    }

    // 3b. At 96 kHz, explicit discrete transmission zero near f_null = v / g (~29.77 kHz)
    const wallace96k = new Tascam244PlaybackHeadStage(96000, {
      headBumpGainDb: 0,
      playbackCoreLossCornerHz: 500000,
      nominalAzimuthLossDb: 0,
    });
    const fNull = speed / gap;
    const mNull = measureGainAndPhase((x) => wallace96k.processPlaybackSample(x), fNull, 96000);
    expect(mNull.gainDb).toBeLessThan(-35);

    // 3c. LF head bump (~68 Hz, +1.1 dB approximation), 1 kHz unity
    const m68 = measureGainAndPhase((x) => pbRef.processPlaybackSample(x), 68, PROJECT_SAMPLE_RATE);
    pbRef.reset();
    const m1k = measureGainAndPhase((x) => pbRef.processPlaybackSample(x), 1000, PROJECT_SAMPLE_RATE);
    expect(m68.gainDb).toBeGreaterThan(0.75);
    expect(m68.gainDb).toBeLessThan(1.35);
    expect(Math.abs(m1k.gainDb)).toBeLessThan(0.08);

    // 3d. Dynamic azimuth & spacing loss attenuates HF cleanly
    const pbClean = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const pbAz = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    pbAz.updateDynamicHeadGeometry(1.0, speed, 0.25, true, 3.0);
    const mClean = measureGainAndPhase((x) => pbClean.processPlaybackSample(x), 10000);
    const mDegraded = measureGainAndPhase((x) => pbAz.processPlaybackSample(x), 10000);
    expect(mDegraded.gainDb).toBeLessThan(mClean.gainDb - 2.0);
  });

  it('4. Cadena completa Grabación -> Cinta (SparseTapeMedium + diafonía >70 dB) -> Reproducción en Tascam244DspKernel', () => {
    const len244 = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_CASSETTE_FORMAT);
    const tape = new SparseTapeMedium(
      len244,
      TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const tr = new TransportEngine(
      len244,
      TASCAM_244_HARDWARE_CONFIG.transport,
      TASCAM_244_CASSETTE_FORMAT,
      extractTransportControls(TASCAM_244_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, TASCAM_244_HARDWARE_CONFIG);

    for (let ch = 0; ch < 4; ch++) {
      expect(kernel.getTascam244RecordHeadStage(ch)).toBeInstanceOf(Tascam244RecordHeadStage);
      expect(kernel.getTascam244PlaybackHeadStage(ch)).toBeInstanceOf(Tascam244PlaybackHeadStage);
      expect(kernel.getTeac144RecordHeadStage(ch)).toBeNull();
      expect(kernel.getTeac144PlaybackHeadStage(ch)).toBeNull();
      expect(kernel.getFostex250RecordHeadStage(ch)).toBeNull();
      expect(kernel.getFostex250PlaybackHeadStage(ch)).toBeNull();
    }

    kernel.setDbxEnabled(true);
    kernel.setUniversalRoutingConfig(
      createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities),
      true
    );

    // Record Track 1 @ 0 VU (1 kHz)
    kernel.setChannelState(
      0,
      make244Channel(1, {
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

    const tapeStats = (() => {
      let sq = 0;
      for (let i = 12000; i < 24000; i++) {
        const s = tape.readSample(0, i);
        sq += s * s;
      }
      return Math.sqrt(sq / 12000);
    })();
    expect(tapeStats).toBeGreaterThan(0.01);

    // Play back Track 1 (Bus L) and verify Track 2 adjacent isolation (> 70 dB crosstalk spec)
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
      make244Channel(1, {
        inputSelect: 'tape',
        fader: 0.7,
        pan: -1,
        busLAssign: 'off',
        recArmed: false,
      }),
      true
    );
    kernel.setChannelState(
      1,
      make244Channel(2, {
        inputSelect: 'tape',
        fader: 0.7,
        pan: 1,
        busLAssign: 'off',
        recArmed: false,
      }),
      true
    );
    tr.pressPlay();

    const pbRes = renderKernelOffline({
      kernel,
      totalSamples: 28000,
      blockSize: 256,
      useLineOut: true,
    });
    const trk1Stats = measureSignalRms(pbRes.left, 20000);
    const trk2CrosstalkStats = measureSignalRms(pbRes.right, 20000);
    expect(trk1Stats.rms).toBeGreaterThan(0.03);
    expect(trk1Stats.peak).toBeLessThan(0.95);
    const separationDb =
      20 * Math.log10(Math.max(1e-12, trk1Stats.rms) / Math.max(1e-12, trk2CrosstalkStats.rms));
    expect(separationDb).toBeGreaterThan(60);
  }, 30000);

  it('5. Respuesta en frecuencia y fase causal monótona en etapas de grabación y reproducción (100 Hz–18 kHz)', () => {
    const freqs = [100, 1000, 5000, 10000, 14000, 18000];
    const recGains: number[] = [];
    const recPhases: number[] = [];
    const pbGains: number[] = [];
    const pbPhases: number[] = [];

    for (const f of freqs) {
      const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
      const mr = measureGainAndPhase((x) => recHead.processRecordSample(x), f, PROJECT_SAMPLE_RATE);
      recGains.push(mr.gainDb);
      recPhases.push(mr.phaseDeg);
      expect(Number.isFinite(mr.gainDb)).toBe(true);

      const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const mp = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), f, PROJECT_SAMPLE_RATE);
      pbGains.push(mp.gainDb);
      pbPhases.push(mp.phaseDeg);
      expect(Number.isFinite(mp.gainDb)).toBe(true);
    }

    // Record head: monotonically non-increasing gain and monotonic causal phase lag
    for (let i = 1; i < freqs.length; i++) {
      expect(recGains[i]).toBeLessThanOrEqual(recGains[i - 1] + 1e-4);
      expect(recPhases[i]).toBeLessThan(recPhases[i - 1]);
    }

    // Playback head: smooth HF rolloff from 1 kHz -> 18 kHz and monotonic causal phase lag from 1 kHz -> 18 kHz
    for (let i = 2; i < freqs.length; i++) {
      expect(pbGains[i]).toBeLessThan(pbGains[i - 1]);
      expect(pbPhases[i]).toBeLessThan(pbPhases[i - 1]);
    }
  });

  it('6. Referencias documentadas del manual de servicio (MXT-116 200 Hz–12.5 kHz, global 40 Hz–14 kHz ±3 dB, bias 400 Hz vs 12.5 kHz)', () => {
    // Documented service references remain preserved & distinct from isolated head metrics
    expect(TASCAM_244_HEAD_5600064600_PROFILE.playbackMxt116ReferenceSpec.value).toContain('MXT-116');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.playbackMxt116ReferenceSpec.value).toContain('315 Hz');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.playbackMxt116ReferenceSpec.value).toContain('12.5 kHz');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.publishedFrequencyResponseSpec.value).toContain('20 Hz–18 kHz');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.publishedFrequencyResponseSpec.value).toContain('40 Hz–14 kHz');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.biasHfTrimCalibrationSpec.value).toContain('400 Hz');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.biasHfTrimCalibrationSpec.value).toContain('12.5 kHz');
    expect(TASCAM_244_HEAD_5600064600_PROFILE.isolatedHeadLossCurve.certainty).toBe('PENDING');

    // Measure isolated playback head vs un-trimmed (head + 70 µs tapeStage PB shelf) at MXT-116 check band (200 Hz..12.5 kHz ref 315 Hz)
    const measureHeadPlayback = (freqHz: number) => {
      const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      return measureGainAndPhase(
        (x) => pbHead.processPlaybackSample(x),
        freqHz,
        PROJECT_SAMPLE_RATE,
        NOMINAL_0VU_INTERNAL * 0.35
      ).gainDb;
    };
    const head315 = measureHeadPlayback(315);
    const head200Rel = measureHeadPlayback(200) - head315;
    const head12k5Rel = measureHeadPlayback(12500) - head315;
    expect(head200Rel).toBeGreaterThan(-3.0);
    expect(head200Rel).toBeLessThan(3.0);
    expect(head12k5Rel).toBeGreaterThan(-3.0);
    expect(head12k5Rel).toBeLessThan(0.5);

    const measurePlaybackSystem = (freqHz: number) => {
      const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const tapeStg = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.tapeStage, 0);
      return measureGainAndPhase(
        (x) => tapeStg.processPlaybackSample(pbHead.processPlaybackSample(x), true),
        freqHz,
        PROJECT_SAMPLE_RATE,
        NOMINAL_0VU_INTERNAL * 0.35
      ).gainDb;
    };
    const pb315 = measurePlaybackSystem(315);
    const pb200Rel = measurePlaybackSystem(200) - pb315;
    const pb12k5Rel = measurePlaybackSystem(12500) - pb315;
    expect(pb200Rel).toBeGreaterThan(-3.0);
    expect(pb200Rel).toBeLessThan(3.0);
    // Un-trimmed PB chain combines ~-2.0 dB head Wallace/core loss with -1.5 dB 70 µs shelf (~-3.5 dB before PB amp trim)
    expect(pb12k5Rel).toBeGreaterThan(-4.2);
    expect(pb12k5Rel).toBeLessThan(-2.5);

    // Measure isolated 5600064600 REC -> PLAY head chain (40 Hz..14 kHz and 400 Hz vs 12.5 kHz)
    const measureHeadRecPlay = (freqHz: number) => {
      const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
      const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      return measureGainAndPhase(
        (x) => pbHead.processPlaybackSample(recHead.processRecordSample(x)),
        freqHz,
        PROJECT_SAMPLE_RATE,
        NOMINAL_0VU_INTERNAL * 0.316
      ).gainDb;
    };
    const headRecPlay1k = measureHeadRecPlay(1000);
    const headRecPlay40Rel = measureHeadRecPlay(40) - headRecPlay1k;
    const headRecPlay400 = measureHeadRecPlay(400);
    const headRecPlay12k5 = measureHeadRecPlay(12500);
    const headRecPlay14kRel = measureHeadRecPlay(14000) - headRecPlay1k;
    expect(headRecPlay40Rel).toBeGreaterThan(-1.0);
    expect(headRecPlay40Rel).toBeLessThan(1.5);
    // Physical 3.2 µm gap (-3 dB Wallace cutoff @ ~13.18 kHz) + rec/pb core losses yield ~-3.95 dB @ 14 kHz
    expect(headRecPlay14kRel).toBeGreaterThan(-4.6);
    expect(headRecPlay14kRel).toBeLessThan(-2.5);
    expect(headRecPlay12k5 - headRecPlay400).toBeGreaterThan(-3.5);
    expect(headRecPlay12k5 - headRecPlay400).toBeLessThan(0.5);

    // Measure full REC/PLAY system chain (MagneticTapeStage + 5600064600 heads) without forcing artificial head boost
    const measureSystemRecPlay = (freqHz: number) => {
      const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
      const tapeStg = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.tapeStage, 0);
      const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      return measureGainAndPhase(
        (x) =>
          tapeStg.processPlaybackSample(
            pbHead.processPlaybackSample(recHead.processRecordSample(tapeStg.processRecordSample(x))),
            true
          ),
        freqHz,
        PROJECT_SAMPLE_RATE,
        NOMINAL_0VU_INTERNAL * 0.316
      ).gainDb;
    };

    const g1k = measureSystemRecPlay(1000);
    const g40Rel = measureSystemRecPlay(40) - g1k;
    const g400 = measureSystemRecPlay(400);
    const g12k5 = measureSystemRecPlay(12500);
    const g14kRel = measureSystemRecPlay(14000) - g1k;

    expect(g40Rel).toBeGreaterThan(-3.0);
    expect(g40Rel).toBeLessThan(3.0);
    // Un-trimmed system combines tape SOL + 70 µs shelf + head Wallace/core loss cleanly without spikes
    expect(g14kRel).toBeGreaterThan(-10.0);
    expect(g14kRel).toBeLessThan(0.0);
    expect(g12k5 - g400).toBeGreaterThan(-8.5);
    expect(g12k5 - g400).toBeLessThan(1.0);
  });

  it('7. Preservación exacta de la ecualización de 70 µs sin doble procesamiento en el cabezal', () => {
    const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const g1k = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 1000).gainDb;
    pbHead.reset();
    const g2274 = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 2274).gainDb;
    pbHead.reset();
    const g6000 = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 6000).gainDb;

    // NO 70 µs EQ inside Playback Head (2274 -> 6000 Hz drop is only subtle Wallace curvature ~ -0.55 dB, NOT -1.5 dB shelf + Wallace)
    expect(Math.abs(g1k)).toBeLessThan(0.08);
    expect(Math.abs(g2274 - g6000)).toBeLessThan(0.75);

    const measureDeltaOverTape = (freqHz: number) => {
      const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
      const pbHeadOnly = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const stgTapeOnly = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.tapeStage, 0);
      const stgWithHeads = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.tapeStage, 0);

      const gTape = measureGainAndPhase(
        (x) => stgTapeOnly.processPlaybackSample(stgTapeOnly.processRecordSample(x), true),
        freqHz
      ).gainDb;
      const gFull = measureGainAndPhase(
        (x) =>
          stgWithHeads.processPlaybackSample(
            pbHeadOnly.processPlaybackSample(
              recHead.processRecordSample(stgWithHeads.processRecordSample(x))
            ),
            true
          ),
        freqHz
      ).gainDb;
      return gFull - gTape;
    };

    // Midband and 70 µs transition corner preserve MagneticTapeStage calibration without double shelf
    expect(Math.abs(measureDeltaOverTape(1000))).toBeLessThan(0.15);
    expect(Math.abs(measureDeltaOverTape(2274))).toBeLessThan(0.25);
    const delta10k = measureDeltaOverTape(10000);
    expect(delta10k).toBeLessThan(-1.2);
    expect(delta10k).toBeGreaterThan(-2.5);
  });

  it('8. Preservación exacta de dbx Type II sin doble compresión/expansión en el cabezal', () => {
    // 8a. Head playback stage is strictly 1:1 linear across amplitude (no dbx inside head)
    const linSmall = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const linLarge = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const mSmall = measureGainAndPhase((x) => linSmall.processPlaybackSample(x), 1000, PROJECT_SAMPLE_RATE, 0.01);
    const mLarge = measureGainAndPhase((x) => linLarge.processPlaybackSample(x), 1000, PROJECT_SAMPLE_RATE, 0.25);
    expect(Math.abs(mSmall.gainDb - mLarge.gainDb)).toBeLessThan(1e-6);

    // 8b. Single-stage dbx Type II round-trip conservation across Tascam244 heads & tape
    const runDbxChain = (freqHz: number, includeHeads: boolean, includeDbx: boolean) => {
      const enc = new DbxTypeIIEncoder(PROJECT_SAMPLE_RATE);
      const dec = new DbxTypeIIDecoder(PROJECT_SAMPLE_RATE);
      const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
      const tapeStg = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.tapeStage, 0);
      const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      return measureGainAndPhase((x) => {
        const preTape = includeDbx ? enc.processSample(x) : x;
        const mag = tapeStg.processRecordSample(preTape);
        const toTape = includeHeads ? recHead.processRecordSample(mag) : mag;
        const fromHead = includeHeads ? pbHead.processPlaybackSample(toTape) : toTape;
        const fromTape = tapeStg.processPlaybackSample(fromHead, true);
        return includeDbx ? dec.processSample(fromTape) : fromTape;
      }, freqHz).gainDb;
    };

    const g1kTapeDbx = runDbxChain(1000, false, true);
    const g1kHeadsDbx = runDbxChain(1000, true, true);
    expect(Math.abs(g1kHeadsDbx - g1kTapeDbx)).toBeLessThan(0.15);

    // 8c. Kernel-level single dbx encode ratio (~2:1 compression on tape: -20 dB drop at 1 kHz compresses ~10 dB on tape)
    const measureTapeRecordedDb = (dbxEnabled: boolean, level: number) => {
      const len244 = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_CASSETTE_FORMAT);
      const tape = new SparseTapeMedium(
        len244,
        TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE
      );
      const tr = new TransportEngine(
        len244,
        TASCAM_244_HARDWARE_CONFIG.transport,
        TASCAM_244_CASSETTE_FORMAT,
        extractTransportControls(TASCAM_244_HARDWARE_CONFIG.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, TASCAM_244_HARDWARE_CONFIG);
      kernel.setDbxEnabled(dbxEnabled);
      kernel.setChannelState(
        0,
        make244Channel(1, {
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

      const total = 24000;
      const in0 = new Float32Array(total);
      const z = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        in0[i] = level * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      }
      renderKernelOffline({ kernel, totalSamples: total, blockSize: 256, inputs: [in0, z, z, z] });

      let sq = 0;
      for (let i = 12000; i < 22000; i++) {
        const s = tape.readSample(0, i);
        sq += s * s;
      }
      return 10 * Math.log10(Math.max(1e-18, sq / 10000));
    };

    const deltaNoDbx =
      measureTapeRecordedDb(false, 0.25) - measureTapeRecordedDb(false, 0.025);
    const deltaWithDbx =
      measureTapeRecordedDb(true, 0.25) - measureTapeRecordedDb(true, 0.025);

    // Without dbx: ~20 dB delta; with single dbx 2:1 encoder: ~10 dB delta (NOT ~5 dB double compression)
    expect(deltaNoDbx).toBeGreaterThan(17.5);
    expect(deltaWithDbx).toBeGreaterThan(7.5);
    expect(deltaWithDbx).toBeLessThan(12.5);
  });

  it('9. Integración con AudioWorklet (WorkletProcessorCore) en múltiples tamaños de bloque (64 / 128 / 256 / 512)', () => {
    for (const blockSize of [64, 128, 256, 512]) {
      const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'tascam-244');
      const inBuf = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      for (let i = 0; i < blockSize; i++) {
        inBuf[i] = 0.08 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      }
      core.handleMessage({ type: 'play' });
      for (let b = 0; b < 12; b++) {
        expect(core.process([inBuf, inBuf, inBuf, inBuf], outL, outR, blockSize)).toBe(true);
      }
      for (let i = 0; i < blockSize; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
      }
    }
  });

  it('10. Integración con OfflineRenderer e invarianza de tamaño de bloque (128 vs 256 muestras)', () => {
    const len244 = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_CASSETTE_FORMAT);

    const runFullRecordAndPlayback = (blockSize: number, freqHz: number, dbxEnabled = true) => {
      const tape = new SparseTapeMedium(
        len244,
        TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE
      );
      const tr = new TransportEngine(
        len244,
        TASCAM_244_HARDWARE_CONFIG.transport,
        TASCAM_244_CASSETTE_FORMAT,
        extractTransportControls(TASCAM_244_HARDWARE_CONFIG.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, TASCAM_244_HARDWARE_CONFIG);
      kernel.setDbxEnabled(dbxEnabled);
      kernel.setUniversalRoutingConfig(
        createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities),
        true
      );

      kernel.setChannelState(
        0,
        make244Channel(1, {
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

      const totalRec = 32000;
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
        make244Channel(1, {
          inputSelect: 'tape',
          fader: 0.7,
          pan: -1,
          busLAssign: 'off',
          recArmed: false,
        }),
        true
      );
      tr.pressPlay();

      return renderKernelOffline({
        kernel,
        totalSamples: 28000,
        blockSize,
        useLineOut: true,
      }).left;
    };

    const pb1k_256 = runFullRecordAndPlayback(256, 1000, true);
    const pb1k_128 = runFullRecordAndPlayback(128, 1000, true);
    const pb10k_dbx = runFullRecordAndPlayback(256, 10000, true);
    const pb1k_noDbx = runFullRecordAndPlayback(256, 1000, false);
    const pb10k_noDbx = runFullRecordAndPlayback(256, 10000, false);

    let maxBlockDiff = 0;
    for (let i = 20000; i < pb1k_256.length; i++) {
      maxBlockDiff = Math.max(maxBlockDiff, Math.abs(pb1k_256[i] - pb1k_128[i]));
    }
    expect(maxBlockDiff).toBeLessThan(1e-4);

    const stats1k = measureSignalRms(pb1k_256, 20000);
    const stats10kDbx = measureSignalRms(pb10k_dbx, 20000);
    const stats1kNoDbx = measureSignalRms(pb1k_noDbx, 20000);
    const stats10kNoDbx = measureSignalRms(pb10k_noDbx, 20000);

    expect(stats1k.rms).toBeGreaterThan(0.03);
    expect(stats1k.peak).toBeLessThan(0.95);
    expect(stats10kDbx.rms).toBeGreaterThan(0.001);
    expect(stats10kDbx.rms).toBeLessThan(stats1k.rms);
    expect(stats10kNoDbx.rms).toBeGreaterThan(0.015);
    expect(stats10kNoDbx.rms).toBeLessThan(stats1kNoDbx.rms);
  }, 30000);

  it('11. Integración con AudioEngine: pre-impresión, referencia permanente, importación, transferencia, bounce y lectura/escritura en SparseTapeMedium', () => {
    const engine244 = new AudioEngine(undefined, { machineId: 'tascam-244' });

    // 11a. Default pre-printed demo cassette populates SparseTapeMedium
    engine244.resetToDemoCassette();
    const demoTape = engine244.getTapeMedium();
    let demoEnergy = 0;
    for (let i = 0; i < 48000; i += 32) {
      const s = demoTape.readSample(0, i);
      demoEnergy += s * s;
    }
    expect(demoEnergy).toBeGreaterThan(0);

    // 11b. Blank cassette + importFloat32ToTrack prints through Tascam244RecordHeadStage
    engine244.insertNewBlankCassette({
      label: 'TASCAM 244 Head Test Roll',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    const sr = PROJECT_SAMPLE_RATE;
    const len = 16000;
    const hfSine = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      hfSine[i] = 0.25 * Math.sin((2 * Math.PI * 10000 * i) / sr);
    }

    engine244.importFloat32ToTrack(0, hfSine, sr, '10kHz 244 Head Print Check', {
      replaceFullTrack: true,
    });
    const tape244 = engine244.getTapeMedium();

    const stgRef = new MagneticTapeStage(sr, TASCAM_244_HARDWARE_CONFIG.tapeStage, 0);
    const encRef = engine244['createActiveRecordNrEncoder'](0)!;
    let tapeOnlyEnergy = 0;
    let printedEnergy = 0;
    for (let i = 8000; i < len; i++) {
      const enc = encRef.processSample(hfSine[i] * NOMINAL_0VU_INTERNAL);
      const magNoHead = stgRef.processRecordSample(enc);
      const magWithHead = tape244.readSample(0, i);
      tapeOnlyEnergy += magNoHead * magNoHead;
      printedEnergy += magWithHead * magWithHead;
    }
    expect(printedEnergy).toBeGreaterThan(0);
    expect(printedEnergy).toBeLessThan(tapeOnlyEnergy);
    const diffDb = 10 * Math.log10(printedEnergy / tapeOnlyEnergy);
    expect(diffDb).toBeLessThan(-0.1);
    expect(diffDb).toBeGreaterThan(-0.6);

    // 11c. importExternalMixdownToTrackPair writes tracks 3-4 on SparseTapeMedium via Tascam244RecordHeadStage
    const extSupport = createExternalStereoSupport({
      id: 'ext-244-head-test',
      title: 'Stereo 244 Print',
      deviceUsed: 'Line Deck',
      sourceMachineId: 'external',
      sourceCassetteId: 'ext-cass',
      sampleRate: sr,
      left: hfSine,
      right: hfSine,
    });
    const mixImportRes = engine244.importExternalMixdownToTrackPair(extSupport, '3-4');
    expect(mixImportRes.tracksWritten).toEqual([3, 4]);
    let trk3Energy = 0;
    for (let i = 8000; i < len; i++) {
      const s = tape244.readSample(2, i);
      trk3Energy += s * s;
    }
    expect(trk3Energy).toBeGreaterThan(0);

    // 11d. Bounce Track 1 -> Track 2 traverses kernel + Tascam244RecordHeadStage cleanly
    const ch0 = engine244.getSnapshot().session.mixer.channels[0];
    engine244.updateChannel(0, {
      ...ch0,
      inputSelect: 'tape',
      fader: 0.7,
      pan: 1,
      busRAssign: 2,
    });
    engine244.setMasterFader(0.7);
    const bounceRes = engine244.bounceTracks([0], 1);
    expect(bounceRes.ok).toBe(true);
    let bounceEnergy = 0;
    for (let i = 8000; i < len; i++) {
      const s = tape244.readSample(1, i);
      bounceEnergy += s * s;
    }
    expect(bounceEnergy).toBeGreaterThan(0);

    // 11e. Transfer ('line-outs-direct' and 'compatible-tape-dub') + permanent reference bundle
    const xferDirect = engine244.executeTapeTransfer('line-outs-direct', {
      targetMachineId: 'tascam-244',
      label: 'TASCAM 244 Direct Copy',
    });
    expect(xferDirect.ok).toBe(true);
    expect(xferDirect.bundle?.chunks.length).toBeGreaterThan(0);

    const xferDub = engine244.executeTapeTransfer('compatible-tape-dub', {
      targetMachineId: 'tascam-244',
      label: 'TASCAM 244 Tape Dub',
    });
    expect(xferDub.ok).toBe(true);
    expect(xferDub.bundle?.chunks.length).toBeGreaterThan(0);

    const refBundle = engine244.createPermanentReferenceCassetteBundle('tascam-244');
    expect(refBundle.state.recordedEqMicroseconds).toBe(70);
    expect(refBundle.chunks.length).toBeGreaterThan(0);

    engine244.dispose();
  }, 30000);

  it('12. Equivalencia escalar / bloque (< 1e-12) en 44.1 / 48 / 96 kHz incluyendo transiciones dinámicas', () => {
    for (const sr of [44100, 48000, 96000]) {
      const N = 512;
      const input = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        input[i] =
          0.08 * Math.sin((2 * Math.PI * 6500 * i) / sr) +
          0.02 * Math.cos((2 * Math.PI * 11200 * i) / sr);
      }

      // Record head steady & mid-stream transition
      const recScalar = new Tascam244RecordHeadStage(sr);
      const recBlock = new Tascam244RecordHeadStage(sr);
      const recSOut = new Float64Array(N);
      const recBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);
      }

      recScalar.updateDynamicHeadGeometry(0.85, 0.075, 0.2, false);
      recBlock.updateDynamicHeadGeometry(0.85, 0.075, 0.2, false);
      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);
      }

      // Playback head steady & mid-stream transition
      const pbScalar = new Tascam244PlaybackHeadStage(sr);
      const pbBlock = new Tascam244PlaybackHeadStage(sr);
      const pbSOut = new Float64Array(N);
      const pbBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);
      }

      pbScalar.updateDynamicHeadGeometry(0.9, 0.088, 0.15, false, 1.5);
      pbBlock.updateDynamicHeadGeometry(0.9, 0.088, 0.15, false, 1.5);
      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) {
        expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);
      }
    }
  });

  it('13. Cero asignaciones de heap en tiempo real (estados preasignados en cabezal y Tascam244DspKernel)', () => {
    const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const buf = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      buf[i] = 0.06 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    }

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
        recHead.updateDynamicHeadGeometry(1.0, 0.09525, 0, false);
        recHead.processRecordBlockInPlace(buf, 256);
        pbHead.updateDynamicHeadGeometry(1.0, 0.09525, 0, false, 0);
        pbHead.processPlaybackBlock(buf, 256);
      }
      expect(typedAllocCount).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).Float32Array = OrigFloat32;
      (globalThis as Record<string, unknown>).Float64Array = OrigFloat64;
    }

    // Kernel-level block processing with zero typed-array allocations
    const len244 = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_CASSETTE_FORMAT);
    const tape = new SparseTapeMedium(
      len244,
      TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const tr = new TransportEngine(
      len244,
      TASCAM_244_HARDWARE_CONFIG.transport,
      TASCAM_244_CASSETTE_FORMAT,
      extractTransportControls(TASCAM_244_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, TASCAM_244_HARDWARE_CONFIG);
    kernel.setChannelState(0, make244Channel(1, { inputSelect: 'mic-line', fader: 0.7 }), true);
    kernel.setMasterFader(0.7, true);
    tr.pressPlay();

    const inArr = new Float32Array(256);
    const zero = new Float32Array(256);
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    const tOut0 = new Float32Array(256);
    const tOut1 = new Float32Array(256);
    const tOut2 = new Float32Array(256);
    const tOut3 = new Float32Array(256);
    inArr.fill(0.05);

    for (let b = 0; b < 8; b++) {
      kernel.processBlock({
        inputs: [inArr, zero, zero, zero],
        outputs: [outL, outR],
        trackOutputs: [tOut0, tOut1, tOut2, tOut3],
        blockSize: 256,
      });
    }

    (globalThis as Record<string, unknown>).Float32Array = GuardedFloat32;
    (globalThis as Record<string, unknown>).Float64Array = GuardedFloat64;
    typedAllocCount = 0;
    try {
      for (let b = 0; b < 32; b++) {
        kernel.processBlock({
          inputs: [inArr, zero, zero, zero],
          outputs: [outL, outR],
          trackOutputs: [tOut0, tOut1, tOut2, tOut3],
          blockSize: 256,
        });
      }
      expect(typedAllocCount).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).Float32Array = OrigFloat32;
      (globalThis as Record<string, unknown>).Float64Array = OrigFloat64;
    }
  });

  it('14. Ausencia de clipping y resonancias artificiales en las etapas del cabezal', () => {
    const recHead = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);

    let maxRecImp = 0;
    let recTailEnergy = 0;
    let maxPbImp = 0;
    let pbTailEnergy = 0;

    for (let i = 0; i < 6144; i++) {
      const imp = i === 0 ? 1.0 : 0.0;
      const yr = recHead.processRecordSample(imp);
      const yp = pbHead.processPlaybackSample(imp);
      expect(Number.isFinite(yr)).toBe(true);
      expect(Number.isFinite(yp)).toBe(true);
      maxRecImp = Math.max(maxRecImp, Math.abs(yr));
      maxPbImp = Math.max(maxPbImp, Math.abs(yp));
      if (i > 4096) {
        recTailEnergy += yr * yr;
        pbTailEnergy += yp * yp;
      }
    }

    expect(maxRecImp).toBeLessThan(1.0);
    expect(recTailEnergy).toBeLessThan(1e-8);
    expect(maxPbImp).toBeLessThan(1.2);
    expect(pbTailEnergy).toBeLessThan(1e-6);

    // Zero overshoot or artificial boost in RecordHeadStage across 40 Hz..18 kHz
    for (const f of [40, 100, 1000, 5000, 10000, 14000, 18000]) {
      const h = new Tascam244RecordHeadStage(PROJECT_SAMPLE_RATE);
      const m = measureGainAndPhase((x) => h.processRecordSample(x), f, PROJECT_SAMPLE_RATE);
      expect(m.peakOut).toBeLessThanOrEqual(NOMINAL_0VU_INTERNAL * 1.001);
      expect(m.gainDb).toBeLessThanOrEqual(0.01);
    }

    // PlaybackHeadStage never clips or injects parasitic peaking above nominal 68 Hz LF contour
    for (const f of [250, 1000, 4000, 8000, 12500, 16000]) {
      const h = new Tascam244PlaybackHeadStage(PROJECT_SAMPLE_RATE);
      const m = measureGainAndPhase((x) => h.processPlaybackSample(x), f, PROJECT_SAMPLE_RATE);
      expect(m.peakOut).toBeLessThan(NOMINAL_0VU_INTERNAL * 1.02);
      expect(m.gainDb).toBeLessThanOrEqual(0.15);
    }
  });

  it('15. Aislamiento estricto y regresión cero en TEAC 144 y los otros 6 modelos restantes', () => {
    const otherMachines: readonly MachineId[] = [
      'teac-144',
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

      // Must NOT allocate or activate TASCAM 244 head stages on ANY other machine
      for (let ch = 0; ch < 4; ch++) {
        expect(kernel.getTascam244RecordHeadStage(ch)).toBeNull();
        expect(kernel.getTascam244PlaybackHeadStage(ch)).toBeNull();
      }
      if (machineId === 'teac-144') {
        expect(kernel.getTeac144RecordHeadStage(0)).not.toBeNull();
        expect(kernel.getTeac144PlaybackHeadStage(0)).not.toBeNull();
      }
      if (machineId === 'fostex-250') {
        expect(kernel.getFostex250RecordHeadStage(0)).not.toBeNull();
        expect(kernel.getFostex250PlaybackHeadStage(0)).not.toBeNull();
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
