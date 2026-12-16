import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { DbxTypeIIEncoder } from '../../dsp/noise-reduction/DbxTypeII';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { RecordingEngine } from '../../engine/RecordingEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { resolveRecordingRouting } from '../../machines/tascam244/Tascam244Routing';
import { createExternalStereoSupport } from '../../session/ExternalMixdown';
import { ChannelMixerState, createInitialTascam244Session } from '../../session/Session';

function makeTone(sampleRate: number, seconds: number, freqHz: number, amp = 0.7): Float32Array {
  const len = Math.floor(sampleRate * seconds);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

function measureRms(buf: Float32Array, startRatio = 0.35): number {
  const start = Math.floor(buf.length * startRatio);
  let sum = 0;
  for (let i = start; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length - start));
}

function updateChan(arr: ChannelMixerState[], idx: number, patch: Partial<ChannelMixerState>) {
  arr[idx] = { ...arr[idx], ...patch };
}

describe('Spec 20.B: Recording Modes, Overwrite, Punch-In, Bounce & External Mixdown', () => {
  it('enforces SYNC 1/2-track routing, rejects incompatible bus/input counts, and validates 4 CH REC confirmation', () => {
    const cassette = createCassetteState({ id: 'cas-w1', label: 'Workflow' });
    const session = createInitialTascam244Session({ id: 'sess-w1', cassetteId: cassette.id });
    const recEngine = new RecordingEngine();

    // 1 track SYNC: CH 1 -> BUS L -> Track 1
    updateChan(session.mixer.channels, 0, { inputSelect: 'mic-line', busLAssign: 1 });
    let r = resolveRecordingRouting('sync', session.mixer.channels, 4);
    expect(r.valid).toBe(true);
    expect(r.armedTrackIndices).toEqual([0]);

    // 2 tracks SYNC: CH 1 -> BUS L (Track 3), CH 2 -> BUS R (Track 2)
    updateChan(session.mixer.channels, 0, { busLAssign: 3 });
    updateChan(session.mixer.channels, 1, { inputSelect: 'mic-line', busRAssign: 2 });
    r = resolveRecordingRouting('sync', session.mixer.channels, 4);
    expect(r.valid).toBe(true);
    expect(r.armedTrackIndices).toEqual([2, 1]);

    // Incompatible: 2 tracks on same BUS L (1 and 3 simultaneously)
    updateChan(session.mixer.channels, 2, { inputSelect: 'mic-line', busLAssign: 1 });
    r = resolveRecordingRouting('sync', session.mixer.channels, 4);
    expect(r.valid).toBe(false);

    // 4 CH REC requires explicit destructive confirmation before pre-erasing all 4 tracks
    updateChan(session.mixer.channels, 3, { inputSelect: 'mic-line' });
    session.recordingMode = 'four-channel';
    const checkUnconfirmed = recEngine.validateStartRecording(session, 4, false);
    expect(checkUnconfirmed.allowed).toBe(false);
    expect(checkUnconfirmed.requiresDestructiveConfirmation).toBe(true);

    const checkConfirmed = recEngine.validateStartRecording(session, 4, true);
    expect(checkConfirmed.allowed).toBe(true);
    expect(checkConfirmed.routing?.armedTrackIndices).toEqual([0, 1, 2, 3]);

    // Respects availablePhysicalInputs cap (only 2 physical inputs -> max 2 direct tracks)
    const checkTwoInputs = recEngine.validateStartRecording(session, 2, true);
    expect(checkTwoInputs.allowed).toBe(true);
    expect(checkTwoInputs.routing?.armedTrackIndices).toEqual([0, 1]);
  });

  it('executes 4 CH REC pre-erase, Punch-In overwrite on Track 2 while Track 1 plays, magnetic bounce, and external mixdown re-record', () => {
    const sampleRate = 44100;
    const cassette = createCassetteState({ id: 'cas-w2', label: 'Production Tape' });
    const tape = new SparseTapeMedium(cassette.totalLengthMeters, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sampleRate);
    const transport = new TransportEngine(cassette.totalLengthMeters);
    const kernel = new Tascam244DspKernel(sampleRate, tape, transport);
    const session = createInitialTascam244Session({ id: 'sess-w2', cassetteId: cassette.id, sampleRate });
    const recEngine = new RecordingEngine();

    // Seed pre-existing Track 1 audio & verify 4 CH REC pre-erase wipes all 4 tracks
    recEngine.commitRecordedRegion({
      session,
      cassette,
      trackIndex: 0,
      startMeters: 0,
      endMeters: 0.2,
      generation: 1,
      recordingLevel: 0,
      dbxEnabled: true,
    });
    expect(session.tracks[0].recordings).toHaveLength(1);
    recEngine.executeFourChannelPreErase(session, cassette, tape);
    expect(session.tracks[0].recordings).toHaveLength(0);

    // Record Track 1 in SYNC (0..0.6s)
    session.recordingMode = 'sync';
    kernel.setRecordingMode('sync');
    kernel.setChannelState(0, { ...session.mixer.channels[0], inputSelect: 'mic-line', fader: 0.7, pan: -1, busLAssign: 1 }, true);
    const lenSamples = Math.floor(0.6 * sampleRate);
    const toneA = makeTone(sampleRate, 0.6, 330, 0.8);
    const empty = new Float32Array(lenSamples);

    transport.pressRecord();
    renderKernelOffline({ kernel, totalSamples: lenSamples, blockSize: 256, inputs: [toneA, empty, empty, empty] });
    recEngine.commitRecordedRegion({
      session,
      cassette,
      trackIndex: 0,
      startMeters: 0,
      endMeters: transport.getSnapshot().positionMeters,
      generation: 1,
      recordingLevel: 0,
      dbxEnabled: true,
    });

    // Return to 0, switch CH1 to TAPE, arm CH2 -> BUS R -> Track 2, PLAY first then Punch-In mid-pass!
    transport.pressStop();
    for (let i = 0; i < 50; i++) transport.step(0.02);
    transport.pressZeroReturn();
    for (let i = 0; i < 200; i++) transport.step(0.02);
    kernel.resetAllDspStates();

    kernel.setChannelState(0, { ...session.mixer.channels[0], inputSelect: 'tape', fader: 0.7, pan: -0.5, busLAssign: 'off' }, true);
    kernel.setChannelState(1, { ...session.mixer.channels[1], inputSelect: 'mic-line', fader: 0.7, pan: 1, busRAssign: 2 }, true);
    const toneB = makeTone(sampleRate, 0.3, 520, 0.8);
    const halfSamples = Math.floor(0.3 * sampleRate);

    transport.pressPlay();
    const firstHalf = renderKernelOffline({ kernel, totalSamples: halfSamples, blockSize: 256, inputs: [empty, toneB, empty, empty] });
    expect(measureRms(firstHalf.left)).toBeGreaterThan(0.04); // Track 1 playing cleanly

    // Punch-In mid-tape while Track 1 continues reproducing!
    transport.pressRecord();
    const punchHalf = renderKernelOffline({ kernel, totalSamples: halfSamples, blockSize: 256, inputs: [empty, toneB, empty, empty] });
    expect(transport.getSnapshot().state).toBe('RECORD');
    expect(measureRms(punchHalf.left)).toBeGreaterThan(0.04); // Track 1 still audible during Track 2 punch-in
    transport.punchOutToPlay();
    expect(transport.getSnapshot().state).toBe('PLAY');

    recEngine.commitRecordedRegion({
      session,
      cassette,
      trackIndex: 1,
      startMeters: 0.02,
      endMeters: 0.05,
      generation: 1,
      recordingLevel: 0,
      dbxEnabled: true,
      operationType: 'punch-in',
    });

    // Magnetic Bounce of Tracks 1+2 into free Track 3 (Gen 2)
    const bounceRes = recEngine.executeMagneticBounce({
      session,
      cassette,
      tape,
      sourceTrackIndices: [0, 1],
      targetTrackIndex: 2,
      durationSeconds: 0.5,
      processBounceAudio: (dur) => {
        const enc = new DbxTypeIIEncoder(sampleRate);
        const stg = new MagneticTapeStage(sampleRate);
        const out = new Float32Array(dur);
        for (let i = 0; i < dur; i++) {
          out[i] = stg.processRecordSample(enc.processSample(tape.readSample(0, i) + tape.readSample(1, i)));
        }
        return out;
      },
    });
    expect(bounceRes.ok).toBe(true);
    expect(session.tracks[2].recordings[0].generation).toBe(2);

    // Enforce bounce cap (no unlimited arbitrary bounces in session)
    recEngine.commitRecordedRegion({ session, cassette, trackIndex: 0, startMeters: 0, endMeters: 0.1, generation: 1, recordingLevel: 0, dbxEnabled: true, operationType: 'bounce' });
    recEngine.commitRecordedRegion({ session, cassette, trackIndex: 1, startMeters: 0, endMeters: 0.1, generation: 1, recordingLevel: 0, dbxEnabled: true, operationType: 'bounce' });
    const blocked = recEngine.validateBouncePlan(session, [0, 1], 3);
    expect(blocked.valid).toBe(false);

    // External Stereo Mixdown -> re-record onto Tracks 3+4 of a fresh session
    const ext = createExternalStereoSupport({
      id: 'ext-1',
      title: 'Mixdown Master',
      deviceUsed: 'Grabador Estéreo CrO2',
      sourceMachineId: 'tascam-244',
      sourceCassetteId: cassette.id,
      sampleRate,
      left: makeTone(sampleRate, 0.3, 440, 0.5),
      right: makeTone(sampleRate, 0.3, 660, 0.5),
    });
    const session2 = createInitialTascam244Session({ id: 'sess-2', cassetteId: cassette.id, sampleRate });
    const reRec = recEngine.rerecordExternalMixdownToTrackPair({
      session: session2,
      cassette,
      tape,
      external: ext,
      targetPair: '3-4',
      processChannelThroughRecordChain: (mono) => mono,
    });
    expect(reRec.tracksWritten).toEqual([3, 4]);
    expect(session2.tracks[2].recordings).toHaveLength(1);
    expect(session2.tracks[3].recordings).toHaveLength(1);
  });
});
