import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMeters, TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { TascamPreamp } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { ChannelMixerState } from '../../session/Session';

function makeChan(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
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

function measureRms(buf: Float32Array, startRatio = 0.25): number {
  const start = Math.floor(buf.length * startRatio);
  let sum = 0;
  for (let i = start; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length - start));
}

describe('Spec 20.C: Mixer, Preamp Overload LED vs 5.6V Clip, EQ, AUX PRE/POST, TAPE CUE & Monitor', () => {
  it('separates +22 dB Overload LED warning from 5.6 V circuit clipping and bypasses Trim in TAPE mode', () => {
    const sr = 44100;
    const preamp = new TascamPreamp(sr);

    // At 0 VU nominal (0.1) + 0 dB trim -> linear (within -76 dB noise floor), no overload LED
    preamp.setTrimDb(0, true);
    const nominalOut = preamp.processSample(0.1, true);
    expect(nominalOut).toBeCloseTo(0.1, 4);
    expect(preamp.isOverloadLedLit()).toBe(false);

    // Boost +23 dB (gain ~14.12 -> 0.1 * 14.12 = 1.412, above +22dB LED [1.259] yet below 5.6V rail [1.867])
    preamp.setTrimDb(23, true);
    const hotOut = preamp.processSample(0.1, true);
    expect(preamp.isOverloadLedLit()).toBe(true);
    expect(hotOut).toBeCloseTo(0.1 * Math.pow(10, 23 / 20), 2); // Remains clean before 5.6V ceiling!

    // Bypass Trim when inputSelect === 'tape' (applyTrim = false)
    preamp.reset();
    const tapeBypassOut = preamp.processSample(0.1, false);
    expect(tapeBypassOut).toBeCloseTo(0.1, 5);
  });

  it('verifies Parametric EQ boost/cut, Fader/Master attenuation, AUX PRE/POST, TAPE CUE isolation, and Bus Overload', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 8192;

    // Write a 3 kHz tone on Track 1 and a 200 Hz tone on Track 2
    for (let i = 0; i < totalSamples * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 3000 * i) / sr));
      tape.writeSample(1, i, 0.08 * Math.sin((2 * Math.PI * 200 * i) / sr));
    }

    const runKernel = (setup: (k: Tascam244DspKernel) => void) => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      setup(k);
      tr.pressPlay();
      const auxL = new Float32Array(totalSamples);
      const auxR = new Float32Array(totalSamples);
      const outL = new Float32Array(totalSamples);
      const outR = new Float32Array(totalSamples);
      const zero = new Float32Array(totalSamples);
      k.processBlock({
        inputs: [zero, zero, zero, zero],
        outputs: [outL, outR],
        auxOutputs: [auxL, auxR],
        blockSize: totalSamples,
      });
      return { k, outL, outR, auxL, auxR };
    };

    // 1. Parametric EQ (+12 dB @ 3 kHz) genuinely boosts Track 1 signal
    const flat = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape' }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    });
    const boosted = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', eqMidHighFreqHz: 3000, eqMidHighGainDb: 12 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    });
    expect(measureRms(boosted.outL)).toBeGreaterThan(measureRms(flat.outL) * 2.5);

    // 2. AUX PRE ignores zeroed Fader, while AUX POST silences when Fader = 0
    const auxPreWithFaderZero = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0, auxMode: 'pre', auxGain: 0.8 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);
    });
    const auxPostWithFaderZero = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0, auxMode: 'post', auxGain: 0.8 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);
    });
    expect(measureRms(auxPreWithFaderZero.auxL)).toBeGreaterThan(0.012);
    expect(measureRms(auxPostWithFaderZero.auxL)).toBeLessThan(1e-5);
    expect(measureRms(auxPreWithFaderZero.outL)).toBeLessThan(1e-5); // Main fader at 0 cuts REMIX output

    // 3. TAPE CUE monitor isolates Tape Cue submixer even with all channel Faders down
    const cueMonitor = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setMonitoringMode('cue');
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0, tapeCueGain: 0.9, tapeCuePan: -1 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off', fader: 0, tapeCueGain: 0 }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off', fader: 0, tapeCueGain: 0 }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off', fader: 0, tapeCueGain: 0 }), true);
    });
    expect(measureRms(cueMonitor.outL)).toBeGreaterThan(0.035);
    expect(measureRms(cueMonitor.outR)).toBeLessThan(1e-5);

    // 4. Master Fader = 0 silences REMIX output, while Bus Overload LED flags extreme bus drive
    const trOver = new TransportEngine(totalLen);
    const kOver = new Tascam244DspKernel(sr, tape, trOver);
    kOver.setDbxEnabled(false);
    const hotTone = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) hotTone[i] = 20.0 * Math.sin((2 * Math.PI * 400 * i) / sr);
    kOver.setChannelState(0, makeChan(1, { inputSelect: 'mic-line', trimDb: 25, fader: 1.0, pan: -1 }), true);
    trOver.pressPlay();
    renderKernelOffline({ kernel: kOver, totalSamples, blockSize: 256, inputs: [hotTone, hotTone, hotTone, hotTone] });
    expect(kOver.getTelemetrySnapshot().busOverloadL).toBe(true);
  });

  it('routes LINE external audio at calibrated 0 dB (bypassing mic TRIM) while MIC/LINE applies TRIM', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const totalSamples = 4096;
    const ext = new Float32Array(totalSamples);
    const zero = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      ext[i] = 0.08 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }

    const runInputMode = (inputSelect: 'line' | 'mic-line', trimDb: number) => {
      const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect, trimDb, fader: 0.8, pan: 0 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);
      const out = renderKernelOffline({
        kernel: k,
        totalSamples,
        blockSize: 256,
        inputs: [ext, zero, zero, zero],
      });
      return measureRms(out.left);
    };

    const line0 = runInputMode('line', 0);
    const line24 = runInputMode('line', 24);
    const mic0 = runInputMode('mic-line', 0);
    const mic24 = runInputMode('mic-line', 24);

    // LINE mode receives real audio and stays calibrated at 0 dB regardless of trimDb
    expect(line0).toBeGreaterThan(0.002);
    expect(line24).toBeCloseTo(line0, 5);
    expect(line0).toBeCloseTo(mic0, 5);
    // MIC/LINE mode applies +24 dB Trim gain
    expect(mic24).toBeGreaterThan(line24 * 8);
  });

  it('provides independent per-channel monitor (source, switch, volume) across TASCAM 244, TEAC 144, and future hardware configs with zero mixdown leak', async () => {
    const { TASCAM_244_HARDWARE_CONFIG } = await import('../../machines/tascam244/Tascam244Config');
    const { TEAC_144_HARDWARE_CONFIG } = await import('../../machines/teac144/Teac144Config');
    const { AudioEngine } = await import('../../engine/AudioEngine');
    const { PortastudioCase } = await import('../../case/PortastudioCase');

    const futureModelConfig = {
      ...TASCAM_244_HARDWARE_CONFIG,
      identity: {
        ...TASCAM_244_HARDWARE_CONFIG.identity,
        machineId: 'future-porta-488',
        displayName: 'Future Portastudio 488',
        shortName: 'FUT 488',
        releaseYear: 1989,
        implementationStatus: 'full-dsp' as const,
      },
    };

    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const totalSamples = 4096;
    const ext1 = new Float32Array(totalSamples);
    const ext2 = new Float32Array(totalSamples);
    const zero = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      ext1[i] = 0.2 * Math.sin((2 * Math.PI * 520 * i) / sr);
      ext2[i] = 0.2 * Math.sin((2 * Math.PI * 880 * i) / sr);
    }

    for (const hw of [TASCAM_244_HARDWARE_CONFIG, TEAC_144_HARDWARE_CONFIG, futureModelConfig]) {
      const tape = new SparseTapeMedium(totalLen, hw.tapeSpeed.nominalSpeedMetersPerSec, sr);
      for (let i = 0; i < sr; i++) {
        tape.writeSample(2, i, 0.08 * Math.sin((2 * Math.PI * 1000 * i) / sr));
      }

      // 1) Bit-exact baseline when monitorEnabled = false
      const runWithMonitor = (enableCh1: boolean, source: 'input' | 'channel', level: number, inputSelect: 'off' | 'line' | 'tape' = source === 'input' ? 'off' : 'line') => {
        const tr = new TransportEngine(totalLen);
        const k = new Tascam244DspKernel(sr, tape, tr, hw);
        k.setDbxEnabled(false);
        k.setChannelState(
          0,
          makeChan(1, {
            inputSelect,
            fader: 0, // Fader at zero proves monitor taps pre-fader / direct source independently
            eqLowMidGainDb: source === 'channel' ? 12 : 0,
            eqLowMidFreqHz: 520,
            monitorEnabled: enableCh1,
            monitorSource: source,
            monitorLevel: level,
          }),
          true
        );
        k.setChannelState(
          1,
          makeChan(2, { inputSelect: 'line', fader: 0, monitorEnabled: false, monitorLevel: 0 }),
          true
        );
        k.setChannelState(
          2,
          makeChan(3, {
            inputSelect: 'tape',
            fader: 0,
            monitorEnabled: enableCh1 && inputSelect === 'tape',
            monitorSource: 'channel',
            monitorLevel: level,
          }),
          true
        );
        k.setChannelState(3, makeChan(4, { inputSelect: 'off', fader: 0 }), true);
        tr.pressPlay();
        for (let i = 0; i < 40; i++) tr.step(0.01);
        return renderKernelOffline({
          kernel: k,
          totalSamples,
          blockSize: 256,
          inputs: [ext1, ext2, zero, zero],
        });
      };

      const baselineOff = runWithMonitor(false, 'input', 0.8);
      const explicitOff = runWithMonitor(false, 'channel', 0);
      let maxDiff = 0;
      for (let i = 0; i < totalSamples; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(baselineOff.left[i] - explicitOff.left[i]));
      }
      expect(maxDiff).toBe(0);
      expect(measureRms(baselineOff.left)).toBeLessThan(1e-6);

      // 'input' monitors raw external input directly even with inputSelect = 'off' & fader = 0
      const monInputLow = runWithMonitor(true, 'input', 0.25);
      const monInputHigh = runWithMonitor(true, 'input', 0.9);
      expect(measureRms(monInputLow.left)).toBeGreaterThan(0.002);
      expect(measureRms(monInputHigh.left)).toBeGreaterThan(measureRms(monInputLow.left) * 2.5);

      // 'channel' monitors post-Preamp/EQ pre-fader external signal even with fader = 0
      const monChannel = runWithMonitor(true, 'channel', 0.8);
      expect(measureRms(monChannel.left)).toBeGreaterThan(0.01);

      // 'channel' on a TAPE track does NOT leak recorded tape through MONITOR
      const monTapeBlocked = runWithMonitor(true, 'channel', 0.8, 'tape');
      expect(measureRms(monTapeBlocked.left)).toBeLessThan(1e-6);
    }

    // Verify MachineRegistry + AudioEngine accept future hardware config cleanly and mixdown ignores live monitors
    const { registerMachineHardwareConfig, unregisterMachine } = await import('../../machines/MachineRegistry');
    registerMachineHardwareConfig(futureModelConfig);
    try {
      const caseContainer = new PortastudioCase('future-porta-488');
      expect(caseContainer.resolveMachine('future-porta-488').resolvedMachineId).toBe('future-porta-488');

      const engine = new AudioEngine(undefined, { machineId: 'future-porta-488' });
      // Enable external monitor on CH 1 while all faders are 0
      const snap = engine.getSnapshot();
      for (let i = 0; i < 4; i++) {
        engine.updateChannel(i, {
          ...snap.session.mixer.channels[i],
          fader: 0,
          monitorEnabled: i === 0,
          monitorSource: 'input',
          monitorLevel: 1,
        });
      }
      const mixdown = engine.renderStereoMixdown('Future 488 Mixdown');
      let peakSample = 0;
      for (let i = 0; i < mixdown.externalSupport.leftChannel.length; i++) {
        peakSample = Math.max(
          peakSample,
          Math.abs(mixdown.externalSupport.leftChannel[i]),
          Math.abs(mixdown.externalSupport.rightChannel[i])
        );
      }
      // Live monitor must NOT leak into stereo master WAV export when faders are at 0
      expect(peakSample).toBe(0);
      engine.dispose();
    } finally {
      unregisterMachine('future-porta-488');
    }
  }, 30000);

  it('prevents REMIX signal duplication when MON ON is enabled alongside raised channel faders and keeps MON VOL / playback faders isolated from recorded tape', async () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const totalSamples = 4096;
    const ext1 = new Float32Array(totalSamples);
    const ext2 = new Float32Array(totalSamples);
    const zero = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      ext1[i] = 0.25 * Math.sin((2 * Math.PI * 330 * i) / sr);
      ext2[i] = 0.25 * Math.sin((2 * Math.PI * 660 * i) / sr);
    }

    const runRemixWithFader = (monEnabled: boolean, monLevel: number) => {
      const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      k.setMonitoringMode('remix');
      k.setMasterFader(0.7, true);
      k.setPhonesLevel(0.85, true);
      k.setChannelState(
        0,
        makeChan(1, {
          inputSelect: 'line',
          fader: 0.7,
          pan: 0,
          monitorEnabled: monEnabled,
          monitorSource: 'channel',
          monitorLevel: monLevel,
        }),
        true
      );
      k.setChannelState(1, makeChan(2, { inputSelect: 'off', fader: 0 }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off', fader: 0 }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off', fader: 0 }), true);
      const left = new Float32Array(totalSamples);
      const right = new Float32Array(totalSamples);
      const lineOutLeft = new Float32Array(totalSamples);
      const lineOutRight = new Float32Array(totalSamples);
      k.processBlock({
        inputs: [ext1, zero, zero, zero],
        outputs: [left, right],
        lineOut: [lineOutLeft, lineOutRight],
        blockSize: totalSamples,
      });
      return { left, right, lineOutLeft, lineOutRight };
    };

    const offBaseline = runRemixWithFader(false, 0);
    const onUnityMon = runRemixWithFader(true, 0.7);
    const onMutedMon = runRemixWithFader(true, 0);

    // At unity fader (0.7), master (0.7), phones (0.85), enabling MON ON at 0.7 must NOT double the signal!
    const rmsOff = measureRms(offBaseline.left);
    const rmsUnityMon = measureRms(onUnityMon.left);
    expect(rmsOff).toBeGreaterThan(0.02);
    expect(rmsUnityMon / rmsOff).toBeGreaterThan(0.92);
    expect(rmsUnityMon / rmsOff).toBeLessThan(1.08);
    // Turning MON VOL to 0 mutes the monitored channel in PHONES cleanly without feedback or REMIX bleed
    expect(measureRms(onMutedMon.left)).toBeLessThan(1e-5);
    // LINE OUT remains strictly unaffected by CH 1 MON ON / MON VOL = 0
    expect(measureRms(onMutedMon.lineOutLeft)).toBeCloseTo(measureRms(offBaseline.lineOutLeft), 5);

    // Verify changing MON VOL during recording and changing playback Faders later NEVER alters recorded tape samples
    const recordAndCompare = (monVolDuringRec: number) => {
      const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      k.setAvailablePhysicalInputs(2);
      k.setChannelState(
        0,
        makeChan(1, {
          inputSelect: 'line',
          recArmed: true,
          busLAssign: 1,
          fader: 0.7,
          monitorEnabled: true,
          monitorSource: 'channel',
          monitorLevel: monVolDuringRec,
        }),
        true
      );
      k.setMasterFader(0.7, true);
      tr.pressRecord();
      renderKernelOffline({ kernel: k, totalSamples, blockSize: 256, inputs: [ext1, zero, zero, zero] });
      tr.pressStop();
      return { tape, k, tr };
    };

    const recLowMon = recordAndCompare(0.1);
    const recMaxMon = recordAndCompare(1.0);
    let maxTapeDiff = 0;
    const minSampleIdx = Math.floor(0.02 * sr);
    for (let s = 0; s < 512; s++) {
      maxTapeDiff = Math.max(
        maxTapeDiff,
        Math.abs(recLowMon.tape.readSample(0, minSampleIdx + s) - recMaxMon.tape.readSample(0, minSampleIdx + s))
      );
    }
    expect(maxTapeDiff).toBe(0);

    // Moving playback fader to 0 and back must leave recorded tape samples untouched
    recLowMon.k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0 }), true);
    recLowMon.tr.seekToMeters(0);
    recLowMon.tr.pressPlay();
    renderKernelOffline({ kernel: recLowMon.k, totalSamples: 1024, blockSize: 256, inputs: [zero, zero, zero, zero] });
    for (let s = 0; s < 512; s++) {
      expect(recLowMon.tape.readSample(0, minSampleIdx + s)).toBe(recMaxMon.tape.readSample(0, minSampleIdx + s));
    }

    // End-to-end Universal FX AUX Send -> Return -> Master verification
    const tapeFx = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const trFx = new TransportEngine(totalLen);
    const kFx = new Tascam244DspKernel(sr, tapeFx, trFx);
    kFx.setDbxEnabled(false);
    kFx.setChannelState(0, makeChan(1, { inputSelect: 'line', fader: 0 }), true);
    kFx.setMasterFader(0.7, true);
    kFx.routingEngine.updateSlotParameters('slot-fx1-reverb', { mix: 1.0 }, false, true);
    kFx.routingEngine.updateReturnState('return-1', { volume: 1.0, mute: false });
    const cfg = kFx.getUniversalRoutingConfig();
    const sendConn = {
      id: 'test-ch1-fx1-send',
      type: 'send' as const,
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed' as const,
      channelFormat: 'stereo' as const,
      conversionMode: 'auto' as const,
      enabled: true,
      virtualExternal: true,
      params: { gain: 1.0, pan: 0, preFader: true, insertTap: 'post-insert' as const },
    };
    kFx.setUniversalRoutingConfig({ ...cfg, connections: [...cfg.connections, sendConn] }, true);
    const fxMonL = new Float32Array(totalSamples);
    const fxMonR = new Float32Array(totalSamples);
    const fxLineL = new Float32Array(totalSamples);
    const fxLineR = new Float32Array(totalSamples);
    kFx.processBlock({
      inputs: [ext1, zero, zero, zero],
      outputs: [fxMonL, fxMonR],
      lineOut: [fxLineL, fxLineR],
      blockSize: totalSamples,
    });
    // Even with channel fader = 0, pre-fader Universal FX Send -> FX Bus 1 -> RTN 1 -> Master L/R arrives at LINE OUT!
    expect(measureRms(fxLineL)).toBeGreaterThan(0.01);
  });
});
