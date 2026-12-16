import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import {
  CLARION_XA5500_HEAD_RESERVATION,
  CLARION_XD5500_HEAD_PROFILE,
  ClarionXd5500PlaybackHeadStage,
  ClarionXd5500RecordHeadStage,
  createClarionXd5500PhysicalHeadSpec,
  evaluateClarionXd5500WallaceGapLoss,
} from '../../dsp/heads/ClarionXd5500HeadStage';
import { CUTEC_MR402_HEAD_PROFILE } from '../../dsp/heads/CutecMr402HeadStage';
import { FOSTEX_250_HEAD_PROFILE } from '../../dsp/heads/Fostex250HeadStage';
import { PhysicalTapeHeadCoupler } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import { TASCAM_244_HEAD_5600064600_PROFILE } from '../../dsp/heads/Tascam244Head5600064600';
import { TEAC_144_HEAD_60574550_PROFILE } from '../../dsp/heads/Teac144Head60574550';
import { YAMAHA_MT44_HEAD_PROFILE } from '../../dsp/heads/YamahaMt44HeadStage';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import {
  CLARION_5500_CONFIG,
  CLARION_XD5500_CASSETTE_FORMAT,
} from '../../machines/clarion5500/Clarion5500Config';
import { CLARION_5500_HARDWARE_CONFIG } from '../../machines/clarion5500/Clarion5500HardwareConfig';
import { ClarionXa5500StereoDeck } from '../../machines/clarion5500/ClarionXa5500StereoDeck';
import { ClarionXd5500RecorderUnit } from '../../machines/clarion5500/ClarionXd5500RecorderUnit';
import { createDefaultClarion5500SystemSessionExtension } from '../../session/MachineSessionExtensions';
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

function measureToneRms(
  buf: Float32Array,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const start = Math.floor(buf.length * 0.25);
  const end = Math.max(start + 1, Math.floor(buf.length * 0.85));
  const totalLen = end - start;
  const segLen =
    freqHz >= 2000
      ? Math.min(totalLen, Math.max(512, Math.floor(sampleRate * 0.025)))
      : totalLen;
  const segCount = Math.max(1, Math.floor(totalLen / segLen));
  const offsets =
    freqHz >= 2000 ? [-0.0035, -0.0023, -0.0012, 0, 0.0012, 0.0023, 0.0035] : [0];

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
      const val = (Math.sqrt(re * re + im * im) / Math.max(1e-9, winSum)) * Math.SQRT2;
      if (val > bestRms) bestRms = val;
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

function makeSine(
  length: number,
  freqHz: number,
  amp: number,
  sampleRate = PROJECT_SAMPLE_RATE
): Float32Array {
  const out = new Float32Array(length);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin(w * i);
  }
  return out;
}

function createClarionHarness(sampleRate = PROJECT_SAMPLE_RATE) {
  const len = getCassettePhysicalLengthMetersForFormat('C-60', CLARION_XD5500_CASSETTE_FORMAT);
  const cassette = createCassetteState({
    id: `cas-clarion-head-${Math.random().toString(36).slice(2, 7)}`,
    label: 'Clarion XD-5500 Head Probe',
    formulationId: 'tdk-sa',
    lengthCode: 'C-60',
    hardwareConfig: CLARION_5500_HARDWARE_CONFIG,
  });
  const tape = new SparseTapeMedium(len, 0.09525, sampleRate, 4);
  const transport = new TransportEngine(
    len,
    CLARION_5500_HARDWARE_CONFIG.transport,
    CLARION_XD5500_CASSETTE_FORMAT,
    extractTransportControls(CLARION_5500_HARDWARE_CONFIG.controls)
  );
  const kernel = new Tascam244DspKernel(
    sampleRate,
    tape,
    transport,
    CLARION_5500_HARDWARE_CONFIG
  );
  const sys = kernel.getClarion5500System()!;
  return { cassette, tape, transport, kernel, sys };
}

function createMockClarionAudioEngine(): AudioEngine {
  let workletCore: WorkletProcessorCore | null = null;
  const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
  const fakeCtx = {
    sampleRate: PROJECT_SAMPLE_RATE,
    state: 'running' as AudioContextState,
    destination: mockNode(),
    audioWorklet: { addModule: async () => {} },
    resume: async () => {},
    close: async () => {},
    createChannelMerger: () => mockNode(),
    createGain: () => mockNode(),
    createScriptProcessor: () => ({ ...mockNode(), onaudioprocess: null }),
  };
  return new AudioEngine(undefined, {
    machineId: 'clarion-5500',
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode: () => {
      const node = {
        port: {
          onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
          postMessage: (data: unknown) => workletCore?.handleMessage(data),
        },
        onprocessorerror: null,
        connect: () => {},
        disconnect: () => {},
      };
      workletCore = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, (outbound) => {
        node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
      });
      return node as unknown as AudioWorkletNode;
    },
    workletModuleUrl: '/mock/clarion-worklet.js',
  });
}

function recordViaClarionKernel(
  harness: ReturnType<typeof createClarionHarness>,
  modes: [
    'play' | 'rec' | 'send',
    'play' | 'rec' | 'send',
    'play' | 'rec' | 'send',
    'play' | 'rec' | 'send',
  ],
  inputs: [
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
  ],
  totalSamples: number,
  dolbyBEnabled = true
): void {
  const { kernel, transport } = harness;
  const ext = createDefaultClarion5500SystemSessionExtension();
  ext.xd5500.dolbyBEnabled = dolbyBEnabled;
  ext.xd5500.lineModeEnabled = true;
  for (let ch = 0; ch < 4; ch++) {
    ext.xd5500.channels[ch].mode = modes[ch];
    ext.xd5500.channels[ch].gainMode = 'normal';
    ext.xd5500.channels[ch].inputOutputLevel = 0.75;
    ext.xd5500.channels[ch].pan = 0;
  }
  kernel.applyClarion5500Extension(ext);

  transport.pressRecord();
  for (let k = 0; k < 6000; k++) {
    transport.step(1 / PROJECT_SAMPLE_RATE);
  }
  transport.seekToMeters(0);

  const empty = new Float32Array(128);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  for (let offset = 0; offset < totalSamples; offset += 128) {
    const n = Math.min(128, totalSamples - offset);
    const inArr = [
      inputs[0] ? inputs[0].subarray(offset, offset + n) : empty.subarray(0, n),
      inputs[1] ? inputs[1].subarray(offset, offset + n) : empty.subarray(0, n),
      inputs[2] ? inputs[2].subarray(offset, offset + n) : empty.subarray(0, n),
      inputs[3] ? inputs[3].subarray(offset, offset + n) : empty.subarray(0, n),
    ];
    kernel.processBlock({
      inputs: inArr,
      outputs: [outL, outR],
      blockSize: n,
    });
  }
  transport.pressStop();
}

function playbackViaClarionKernel(
  harness: ReturnType<typeof createClarionHarness>,
  totalSamples: number,
  dolbyBEnabled = true
): [Float32Array, Float32Array, Float32Array, Float32Array] {
  const { kernel, transport } = harness;
  const ext = createDefaultClarion5500SystemSessionExtension();
  ext.xd5500.dolbyBEnabled = dolbyBEnabled;
  for (let ch = 0; ch < 4; ch++) {
    ext.xd5500.channels[ch].mode = 'play';
    ext.xd5500.channels[ch].inputOutputLevel = 0.75;
    ext.xd5500.channels[ch].pan = 0;
  }
  kernel.applyClarion5500Extension(ext);

  transport.pressPlay();
  for (let k = 0; k < 6000; k++) {
    transport.step(1 / PROJECT_SAMPLE_RATE);
  }
  transport.seekToMeters(0);

  const tracks: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(totalSamples),
    new Float32Array(totalSamples),
    new Float32Array(totalSamples),
    new Float32Array(totalSamples),
  ];
  const empty = new Float32Array(128);
  const inArr = [empty, empty, empty, empty];
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  const tr0 = new Float32Array(128);
  const tr1 = new Float32Array(128);
  const tr2 = new Float32Array(128);
  const tr3 = new Float32Array(128);

  for (let offset = 0; offset < totalSamples; offset += 128) {
    const n = Math.min(128, totalSamples - offset);
    kernel.processBlock({
      inputs: inArr,
      outputs: [outL, outR],
      trackOutputs: [tr0, tr1, tr2, tr3],
      blockSize: n,
    });
    tracks[0].set(tr0.subarray(0, n), offset);
    tracks[1].set(tr1.subarray(0, n), offset);
    tracks[2].set(tr2.subarray(0, n), offset);
    tracks[3].set(tr3.subarray(0, n), offset);
  }
  transport.pressStop();
  return tracks;
}

describe('Clarion XD-5500 (1983) — Cabezal magnético combinado 2 cabezales + Integración C.A.S.E.', () => {
  it('1. Activación exclusiva para clarion-5500 (XD-5500) y cero instanciación en los otros 7 modelos', () => {
    const harness = createClarionHarness();
    for (let ch = 0; ch < 4; ch++) {
      expect(harness.kernel.getClarionXd5500RecordHeadStage(ch)).toBeInstanceOf(
        ClarionXd5500RecordHeadStage
      );
      expect(harness.kernel.getClarionXd5500PlaybackHeadStage(ch)).toBeInstanceOf(
        ClarionXd5500PlaybackHeadStage
      );
      expect(harness.kernel.getTeac144RecordHeadStage(ch)).toBeNull();
      expect(harness.kernel.getTascam244RecordHeadStage(ch)).toBeNull();
      expect(harness.kernel.getFostex250RecordHeadStage(ch)).toBeNull();
      expect(harness.kernel.getYamahaMt44RecordHeadStage(ch)).toBeNull();
      expect(harness.kernel.getCutecMr402RecordHeadStage(ch)).toBeNull();
    }

    const otherMachines: readonly MachineId[] = [
      'teac-144',
      'tascam-244',
      'tascam-246',
      'fostex-250',
      'fostex-x15',
      'yamaha-mt44',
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
      const tr = new TransportEngine(
        len,
        cfg.transport,
        cfg.cassette.defaultFormatSpec,
        extractTransportControls(cfg.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, tr, cfg);
      for (let ch = 0; ch < 4; ch++) {
        expect(kernel.getClarionXd5500RecordHeadStage(ch)).toBeNull();
        expect(kernel.getClarionXd5500PlaybackHeadStage(ch)).toBeNull();
      }

      // Verificar que las demás máquinas continúan reproduciendo con normalidad
      for (let i = 0; i < 4096; i++) {
        tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
      }
      const session = createInitialSessionForMachine({
        id: `iso-${machineId}`,
        cassetteId: `cas-${machineId}`,
        machineId,
        sampleRate: PROJECT_SAMPLE_RATE,
      });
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
      if (machineId === 'yamaha-mt44') {
        kernel.getYamahaMt44System()!.mt44.pressPlay();
      } else {
        tr.pressPlay();
      }
      for (let k = 0; k < 6000; k++) tr.step(1 / PROJECT_SAMPLE_RATE);
      if (machineId !== 'yamaha-mt44') tr.seekToMeters(0);
      const inArr = Array.from({ length: kernel.channelCount }, () => new Float32Array(128));
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      const cap = new Float32Array(2048);
      for (let off = 0; off < cap.length; off += 128) {
        kernel.processBlock({ inputs: inArr, outputs: [outL, outR], blockSize: 128 });
        cap.set(outL, off);
      }
      expect(measureSignalRms(cap, 0.25, 0.9)).toBeGreaterThan(0.01);
    }
  });

  it('2. Aislamiento estricto XD-5500 vs XA-5500 (identificador reservado, cero copia o herencia de parámetros)', () => {
    expect(CLARION_XA5500_HEAD_RESERVATION.moduleId).toBe('clarion-xa5500-stereo-deck');
    expect(CLARION_XA5500_HEAD_RESERVATION.implementationStatus).toBe('RESERVED_SEPARATE_MODULE');
    expect(CLARION_XA5500_HEAD_RESERVATION.inheritsXd5500HeadProfile).toBe(false);
    expect(CLARION_XA5500_HEAD_RESERVATION.sharedParametersAssumed).toBe(false);

    const harness = createClarionHarness();
    const stereoDeck = harness.sys.stereoDeck;
    expect(stereoDeck).toBeInstanceOf(ClarionXa5500StereoDeck);
    // XA-5500 Stereo Deck NO comparte ni instancia etapas ClarionXd5500HeadStage
    expect((stereoDeck as unknown as { recordHeadStages?: unknown }).recordHeadStages).toBeUndefined();
    expect((stereoDeck as unknown as { playbackHeadStages?: unknown }).playbackHeadStages).toBeUndefined();
    expect((stereoDeck as unknown as { sharedPhysicalHeadSpec?: unknown }).sharedPhysicalHeadSpec).toBeUndefined();
    expect(stereoDeck.transport.getActiveNominalSpeedMetersPerSec()).toBe(0.047625);
    expect(harness.sys.xd5500.transport.getActiveNominalSpeedMetersPerSec()).toBe(0.09525);
  });

  it('3. Certeza documental estricta: VERIFIED vs PENDING (null) sin invención ni copia de otros modelos vs NOT_APPLICABLE vs APPROXIMATION', () => {
    // VERIFIED
    expect(CLARION_XD5500_HEAD_PROFILE.manufacturer.value).toBe('Clarion');
    expect(CLARION_XD5500_HEAD_PROFILE.manufacturer.certainty).toBe('VERIFIED');
    expect(CLARION_XD5500_HEAD_PROFILE.model.value).toBe('XD-5500');
    expect(CLARION_XD5500_HEAD_PROFILE.releaseYear.value).toBe(1983);
    expect(CLARION_XD5500_HEAD_PROFILE.nominalSpeedIps.value).toBeCloseTo(3.75, 6);
    expect(CLARION_XD5500_HEAD_PROFILE.nominalSpeedMetersPerSec.value).toBe(0.09525);
    expect(CLARION_XD5500_HEAD_PROFILE.nominalSpeedMetersPerSec.certainty).toBe('VERIFIED');
    expect(CLARION_XD5500_HEAD_PROFILE.noiseReductionArchitecture.certainty).toBe('VERIFIED');
    expect(CLARION_XD5500_HEAD_PROFILE.headArchitecture.certainty).toBe('VERIFIED');

    // Mediciones globales publicadas para Clarion XD5 (OTT junio 1984): referencia del equipo completo, NO cabezal aislado
    expect(CLARION_XD5500_HEAD_PROFILE.publishedSystemCrosstalkDb.value).toBe(-60);
    expect(CLARION_XD5500_HEAD_PROFILE.publishedSystemCrosstalkDb.source).toContain('equipo completo');
    expect(CLARION_XD5500_HEAD_PROFILE.publishedSystemSnrDb.value).toBe(64);
    expect(CLARION_XD5500_HEAD_PROFILE.publishedSystemSnrDb.source).toContain('equipo completo');

    // Todos los datos desconocidos de la sección 2 deben permanecer PENDING y estrictamente null
    expect(CLARION_XD5500_HEAD_PROFILE.partNumber.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.partNumber.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.originalHeadManufacturer.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.originalHeadManufacturer.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.coreMaterialAndComposition.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.coreMaterialAndComposition.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.polePieceMaterial.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.polePieceMaterial.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.eraseHeadMaterial.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.eraseHeadMaterial.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.documentedGapLengthMeters.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.documentedGapLengthMeters.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.gapLengthAndGeometry.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.gapLengthAndGeometry.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.effectiveTapeContactWidthMeters.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.effectiveTapeContactWidthMeters.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.fourTrackLayoutAndDimensions.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.fourTrackLayoutAndDimensions.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.biasOscillatorFrequencyHz.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.biasOscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.originalBiasCurrentAmps.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.originalBiasCurrentAmps.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.originalRecordEq.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.originalRecordEq.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.originalPlaybackEq.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.originalPlaybackEq.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.calibrationReferenceFrequencies.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.calibrationReferenceFrequencies.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.referenceMagneticFluxLevel.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.referenceMagneticFluxLevel.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.azimuthAdjustmentProcedure.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.azimuthAdjustmentProcedure.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.magneticSaturationValues.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.magneticSaturationValues.certainty).toBe('PENDING');
    expect(CLARION_XD5500_HEAD_PROFILE.publishedSystemDistortion.value).toBeNull();
    expect(CLARION_XD5500_HEAD_PROFILE.publishedSystemDistortion.certainty).toBe('PENDING');

    // NOT_APPLICABLE por arquitectura de 2 cabezales y velocidad única 3¾ ips
    expect(CLARION_XD5500_HEAD_PROFILE.separateReproPlaybackHead.certainty).toBe('NOT_APPLICABLE');
    expect(CLARION_XD5500_HEAD_PROFILE.simulSyncMonitoring.certainty).toBe('NOT_APPLICABLE');
    expect(CLARION_XD5500_HEAD_PROFILE.standardSpeed1875Ips.certainty).toBe('NOT_APPLICABLE');

    // APPROXIMATION operativas y sincronización con CLARION_5500_CONFIG
    expect(CLARION_XD5500_HEAD_PROFILE.prototypeEffectiveGapMeters.certainty).toBe('APPROXIMATION');
    expect(CLARION_XD5500_HEAD_PROFILE.headBumpGainDb.value).toBe(0);
    expect(CLARION_XD5500_HEAD_PROFILE.nominalAzimuthLossDb.value).toBe(0);
    expect(CLARION_5500_CONFIG.xd5500.heads.recPlayMaterial.certainty).toBe('PENDING');
    expect(CLARION_5500_CONFIG.xd5500.heads.eraseMaterial.certainty).toBe('PENDING');
    expect(CLARION_5500_CONFIG.xd5500.heads.effectiveGapMeters.value).toBeNull();
    expect(CLARION_5500_CONFIG.xd5500.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(CLARION_5500_CONFIG.xd5500.heads.prototypeGapMeters?.value).toBe(
      CLARION_XD5500_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    );

    // No copia perfiles de TEAC / TASCAM / Fostex / Yamaha / Cutec
    expect(CLARION_XD5500_HEAD_PROFILE).not.toBe(TEAC_144_HEAD_60574550_PROFILE);
    expect(CLARION_XD5500_HEAD_PROFILE).not.toBe(TASCAM_244_HEAD_5600064600_PROFILE);
    expect(CLARION_XD5500_HEAD_PROFILE).not.toBe(FOSTEX_250_HEAD_PROFILE);
    expect(CLARION_XD5500_HEAD_PROFILE).not.toBe(YAMAHA_MT44_HEAD_PROFILE);
    expect(CLARION_XD5500_HEAD_PROFILE).not.toBe(CUTEC_MR402_HEAD_PROFILE);
  });

  it('4. Misma identidad física y geometría compartida del cabezal REC/PLAY entre modos REC y PLAY, con etapas funcionales independientes', () => {
    const xd = new ClarionXd5500RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const sharedSpec = xd.getSharedPhysicalHeadSpec();
    expect(sharedSpec.headId).toBe('clarion-xd5500-combined-rp-head');
    expect(sharedSpec.partNumber).toBeNull();
    expect(sharedSpec.nominalSpeedMetersPerSec).toBe(0.09525);

    for (let t = 0; t < 4; t++) {
      const rec = xd.getRecordHeadStage(t)!;
      const pb = xd.getPlaybackHeadStage(t)!;
      expect(rec.getPhysicalHeadSpec()).toBe(sharedSpec);
      expect(pb.getPhysicalHeadSpec()).toBe(sharedSpec);
      expect(rec.getPrototypeGapMeters()).toBe(pb.getPrototypeGapMeters());
      expect(rec.getNominalSpeedMetersPerSec()).toBe(0.09525);
      expect(pb.getNominalSpeedMetersPerSec()).toBe(0.09525);
      expect(rec.getPartNumber()).toBeNull();
      expect(pb.getPartNumber()).toBeNull();
    }

    // Configurar un entrehierro futuro en una sola especificación física se refleja automáticamente en ambos modos
    const customSpec = createClarionXd5500PhysicalHeadSpec({ prototypeGapMeters: 2.5e-6 });
    const recCustom = new ClarionXd5500RecordHeadStage(48000, undefined, customSpec);
    const pbCustom = new ClarionXd5500PlaybackHeadStage(48000, undefined, customSpec);
    expect(recCustom.getPhysicalHeadSpec()).toBe(pbCustom.getPhysicalHeadSpec());
    expect(recCustom.getPrototypeGapMeters()).toBe(2.5e-6);
    expect(pbCustom.getPrototypeGapMeters()).toBe(2.5e-6);
    expect(pbCustom.getEffectiveGapNullHz()).toBeCloseTo(0.09525 / 2.5e-6, 1);

    // Las etapas funcionales REC y PLAY mantienen estado interno independiente (reset en REC no altera PLAY)
    recCustom.processRecordSample(0.2);
    pbCustom.processPlaybackSample(0.2);
    recCustom.reset();
    expect(pbCustom.processPlaybackSample(0)).not.toBe(0);
  });

  it('5. Separación estricta de señal: Electrónica REC -> Cabezal REC -> Cinta/Borrado (solo REC) -> Cabezal PLAY -> Electrónica PLAY (70 µs + Dolby B)', () => {
    const xd = new ClarionXd5500RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const base = createDefaultClarion5500SystemSessionExtension().xd5500;
    const speed = CLARION_5500_CONFIG.xd5500.tapeSpeed.nominalSpeedMetersPerSec;
    const spm = PROJECT_SAMPLE_RATE / speed;

    // Sembrar señal de prueba previa en pista 0
    for (let i = 0; i < Math.floor(0.1 * spm); i++) {
      xd.tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 800 * i) / PROJECT_SAMPLE_RATE));
    }
    const readRms = (s0: number, s1: number) => {
      let sq = 0;
      const n = Math.max(1, s1 - s0);
      for (let i = s0; i < s1; i++) {
        const v = xd.tape.readSample(0, i);
        sq += v * v;
      }
      return Math.sqrt(sq / n);
    };
    const beforePlayRms = readRms(0, Math.floor(0.04 * spm));
    expect(beforePlayRms).toBeGreaterThan(0.04);

    // En modo PLAY, el cabezal de borrado NUNCA debe activarse ni alterar la cinta
    const playSt = structuredClone(base);
    playSt.channels[0].mode = 'play';
    xd.applySessionState(playSt);
    xd.transport.seekToMeters(0);
    xd.transport.pressPlay();
    while (xd.transport.getPositionMeters() < 0.04) {
      xd.processSample(0, 0, 0, 0, 0, 0, 0, 0, true);
    }
    xd.transport.pressStop();
    expect(readRms(0, Math.floor(0.04 * spm))).toBeCloseTo(beforePlayRms, 6);

    // El cabezal aislado no aplica Dolby B, 70 µs, saturación ni ruido de cinta
    const recHead = new ClarionXd5500RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new ClarionXd5500PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    let recSilMax = 0;
    let pbSilMax = 0;
    for (let i = 0; i < 2048; i++) {
      recSilMax = Math.max(recSilMax, Math.abs(recHead.processRecordSample(0)));
      pbSilMax = Math.max(pbSilMax, Math.abs(pbHead.processPlaybackSample(0)));
    }
    expect(recSilMax).toBe(0);
    expect(pbSilMax).toBe(0);

    // Verificar que MagneticTapeStage conserva 70 µs y Dolby B permanece operativo en XD-5500
    const tapeOnly = new MagneticTapeStage(PROJECT_SAMPLE_RATE, CLARION_5500_CONFIG.xd5500.tapeStage, 0);
    tapeOnly.configure('tdk-sa', 0.5, 1.0, 70);
    expect(xd.isDolbyBEnabled()).toBe(true);
    expect(CLARION_5500_CONFIG.xd5500.heads.tapeEqMicroseconds.value).toBe(70);
  });

  it('6. Física de grabación/reproducción: Wallace gap, velocidad, espaciado, azimut dinámico, LF neutro (0 dB) y fase causal sin cortes artificiales', () => {
    const gap = CLARION_XD5500_HEAD_PROFILE.prototypeEffectiveGapMeters.value;
    expect(evaluateClarionXd5500WallaceGapLoss(0.09525 / gap, gap, 0.09525)).toBeLessThan(1e-6);

    const recHead = new ClarionXd5500RecordHeadStage(PROJECT_SAMPLE_RATE);
    const g1kRec = measureGainAndPhase((x) => recHead.processRecordSample(x), 1000);
    recHead.reset();
    const g14kRec = measureGainAndPhase((x) => recHead.processRecordSample(x), 14000);
    expect(Math.abs(g1kRec.gainDb)).toBeLessThan(0.02);
    expect(g14kRec.gainDb).toBeLessThan(-0.08);
    expect(g14kRec.gainDb).toBeGreaterThan(-0.7);

    // Linealidad estricta en cabezal REC (sin saturación/histéresis de cinta)
    const lowRec = measureGainAndPhase((x) => {
      recHead.reset();
      return recHead.processRecordSample(x);
    }, 1000, PROJECT_SAMPLE_RATE, 0.01);
    const highRec = measureGainAndPhase((x) => {
      recHead.reset();
      return recHead.processRecordSample(x);
    }, 1000, PROJECT_SAMPLE_RATE, 0.45);
    expect(Math.abs(highRec.gainDb - lowRec.gainDb)).toBeLessThan(0.01);

    // Wallace gap-loss discreto en 44.1 / 48 / 96 kHz
    for (const sr of [44100, 48000, 96000]) {
      const pb = new ClarionXd5500PlaybackHeadStage(sr, {
        playbackCoreLossCornerHz: sr * 0.48,
      });
      for (const f of [1000, 5000, 10000, 14000]) {
        pb.reset();
        const meas = measureGainAndPhase((x) => pb.processPlaybackSample(x), f, sr);
        const analyticalDb = 20 * Math.log10(evaluateClarionXd5500WallaceGapLoss(f, gap, 0.09525));
        expect(Math.abs(meas.gainDb - analyticalDb)).toBeLessThan(0.35);
      }
    }

    // Gap mayor -> mayor caída en 14 kHz
    const pbNarrow = new ClarionXd5500PlaybackHeadStage(48000, { prototypeGapMeters: 1.5e-6 });
    const pbWide = new ClarionXd5500PlaybackHeadStage(48000, { prototypeGapMeters: 2.9e-6 });
    const narrow14k = measureGainAndPhase((x) => pbNarrow.processPlaybackSample(x), 14000, 48000);
    const wide14k = measureGainAndPhase((x) => pbWide.processPlaybackSample(x), 14000, 48000);
    expect(wide14k.gainDb).toBeLessThan(narrow14k.gainDb - 1.0);

    // Velocidad reducida y pérdida de espaciado bajan el nulo de Wallace efectivo
    const pbDyn = new ClarionXd5500PlaybackHeadStage(48000);
    const nominalNull = pbDyn.getEffectiveGapNullHz();
    pbDyn.updateDynamicHeadGeometry(1.0, 0.09525 * 0.5, 0, true, 0);
    expect(pbDyn.getEffectiveGapNullHz()).toBeCloseTo(nominalNull * 0.5, 1);
    pbDyn.updateDynamicHeadGeometry(1.0, 0.09525, 0.45, true, 0);
    expect(pbDyn.getEffectiveGapNullHz()).toBeLessThan(nominalNull * 0.7);

    // Azimut dinámico en cabezal y acoplador físico
    const coupler = new PhysicalTapeHeadCoupler(PROJECT_SAMPLE_RATE);
    const couplerCas = createCassetteState({
      id: 'cas-clarion-az',
      label: 'Clarion Azimuth Probe',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: CLARION_5500_HARDWARE_CONFIG,
    });
    coupler.configure({
      cassette: couplerCas,
      hardwareConfig: CLARION_5500_HARDWARE_CONFIG,
      experimentalLab: { enabled: true, virtualAzimuthOffsetDeg: 0.25 },
    });
    expect(coupler.getAzimuthLossDb(0)).toBeGreaterThan(0);

    pbDyn.updateDynamicHeadGeometry(1.0, 0.09525, 0, true, 4.0);
    expect(pbDyn.getEffectiveAzimuthLossDb()).toBeGreaterThan(3.5);
    const az12k = measureGainAndPhase((x) => pbDyn.processPlaybackSample(x), 12000, 48000);
    expect(az12k.gainDb).toBeLessThan(-3.0);

    // Fase causal monótona sin latencia previa y LF head bump neutro (0 dB) por defecto
    const pbCausal = new ClarionXd5500PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    expect(pbCausal.processPlaybackSample(1)).toBeGreaterThan(0.4);
    let prevPhase = 0;
    let prevGain = 0.5;
    for (const f of [500, 2000, 6000, 12000]) {
      pbCausal.reset();
      const res = measureGainAndPhase((x) => pbCausal.processPlaybackSample(x), f);
      expect(res.gainDb).toBeLessThanOrEqual(0.03);
      expect(res.gainDb).toBeLessThanOrEqual(prevGain + 0.02);
      expect(res.phaseDeg).toBeLessThan(0);
      expect(res.phaseDeg).toBeLessThan(prevPhase);
      prevPhase = res.phaseDeg;
      prevGain = res.gainDb;
    }

    const g58Default = measureGainAndPhase((x) => pbCausal.processPlaybackSample(x), 58);
    expect(Math.abs(g58Default.gainDb)).toBeLessThan(0.03);
    const pbWithBump = new ClarionXd5500PlaybackHeadStage(48000, {
      headBumpGainDb: 1.4,
      headBumpFreqHz: 58,
    });
    const g58Bump = measureGainAndPhase((x) => pbWithBump.processPlaybackSample(x), 58, 48000);
    expect(g58Bump.gainDb).toBeGreaterThan(1.1);
  });

  it('7. Grabación y reproducción multipista en las 4 pistas y coherencia de arquitectura 2-head con Dolby B', () => {
    const harness = createClarionHarness();
    const len = 16384;
    const freqs = [440, 660, 990, 1320] as const;
    const inputs: [Float32Array, Float32Array, Float32Array, Float32Array] = [
      makeSine(len, freqs[0], 0.11),
      makeSine(len, freqs[1], 0.11),
      makeSine(len, freqs[2], 0.11),
      makeSine(len, freqs[3], 0.11),
    ];

    recordViaClarionKernel(harness, ['rec', 'rec', 'rec', 'rec'], inputs, len, true);
    const played = playbackViaClarionKernel(harness, len, true);
    for (let t = 0; t < 4; t++) {
      expect(measureToneRms(played[t], freqs[t])).toBeGreaterThan(0.04);
    }
  });

  it('8. Integración completa: WorkletProcessorCore (realtime), renderKernelOffline, ScriptProcessor fallback y todas las rutas directas de AudioEngine', async () => {
    // 8a. Realtime WorkletProcessorCore
    const engine = createMockClarionAudioEngine();
    expect(engine.getSnapshot().session.machineId).toBe('clarion-5500');
    await engine.play();
    await new Promise((r) => setTimeout(r, 15));
    engine.stop();

    // 8b. OfflineRenderer
    const offCas = createCassetteState({
      id: 'cas-clarion-off',
      label: 'Clarion Offline Probe',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: CLARION_5500_HARDWARE_CONFIG,
    });
    const offSession = createInitialSessionForMachine({
      id: 'clarion-off',
      cassetteId: 'cas-clarion-off',
      machineId: 'clarion-5500',
      sampleRate: PROJECT_SAMPLE_RATE,
    });
    const offTape = new SparseTapeMedium(
      offCas.totalLengthMeters,
      0.09525,
      PROJECT_SAMPLE_RATE,
      4
    );
    const offTr = new TransportEngine(
      offCas.totalLengthMeters,
      CLARION_5500_HARDWARE_CONFIG.transport,
      CLARION_XD5500_CASSETTE_FORMAT,
      extractTransportControls(CLARION_5500_HARDWARE_CONFIG.controls)
    );
    const offKernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      offTape,
      offTr,
      CLARION_5500_HARDWARE_CONFIG
    );
    offKernel.applyClarion5500Extension(offSession.machineExtensions!['clarion-5500']!);
    const recHead = new ClarionXd5500RecordHeadStage(PROJECT_SAMPLE_RATE);
    for (let i = 0; i < 4096; i++) {
      offTape.writeSample(
        0,
        i,
        recHead.processRecordSample(0.08 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE))
      );
    }
    offTr.seekToMeters(0);
    offTr.pressPlay();
    for (let k = 0; k < 6000; k++) offTr.step(1 / PROJECT_SAMPLE_RATE);
    offTr.seekToMeters(0);
    const offRes = renderKernelOffline({
      kernel: offKernel,
      totalSamples: 4096,
      blockSize: 128,
    });
    expect(measureToneRms(offRes.left, 1000)).toBeGreaterThan(0.02);

    // 8c. AudioEngine rutas directas: pre-print demo, permanent ref, import, mixdown import, bounce, transfer
    engine.resetToDemoCassette();
    expect(engine.hasChannelRecordedAudio(0)).toBe(true);

    const refBundle = engine.createPermanentReferenceCassetteBundle('clarion-5500');
    expect(refBundle.state.recordedEqMicroseconds).toBe(70);
    expect(refBundle.state.recordedNrSystem).toBe('dolby-b');
    expect(refBundle.state.recordedSpeedMetersPerSec).toBe(0.09525);
    expect(refBundle.chunks.length).toBeGreaterThan(0);

    engine.insertNewBlankCassette({
      label: 'Clarion XD-5500 Bounce Test',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    const impSig = makeSine(8192, 650, 0.25, PROJECT_SAMPLE_RATE);
    engine.importFloat32ToTrack(0, impSig, PROJECT_SAMPLE_RATE, 'Clarion Import', {
      replaceFullTrack: true,
    });
    expect(engine.hasChannelRecordedAudio(0)).toBe(true);

    const mixRendered = engine.renderStereoMixdown('Clarion Export Para Import');
    const mixImportRes = engine.importExternalMixdownToTrackPair(
      mixRendered.externalSupport,
      '1-2'
    );
    expect(mixImportRes.tracksWritten).toEqual([1, 2]);

    const bounceRes = engine.bounceTracks([0, 1], 3);
    expect(bounceRes.ok).toBe(true);
    expect(engine.hasChannelRecordedAudio(3)).toBe(true);

    const xferRes = engine.executeTapeTransfer('line-outs-direct', {
      targetMachineId: 'clarion-5500',
      label: 'Clarion Transfer Test',
      mountResult: false,
    });
    expect(xferRes.ok).toBe(true);
    await engine.dispose();

    // 8d. ScriptProcessor fallback
    const fallbackRef: { proc: { onaudioprocess: ((ev: unknown) => void) | null } | null } = {
      proc: null,
    };
    const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
    const fbCtx = {
      sampleRate: PROJECT_SAMPLE_RATE,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: {
        addModule: async () => {
          throw new Error('Worklet unavailable');
        },
      },
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => mockNode(),
      createGain: () => mockNode(),
      createScriptProcessor: () => {
        fallbackRef.proc = { ...mockNode(), onaudioprocess: null };
        return fallbackRef.proc;
      },
    };
    const fbEngine = new AudioEngine(undefined, {
      machineId: 'clarion-5500',
      createAudioContext: () => fbCtx as unknown as AudioContext,
    });
    fbEngine.insertNewBlankCassette({
      label: 'Clarion FB',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    fbEngine.importFloat32ToTrack(
      0,
      makeSine(8192, 880, 0.2, PROJECT_SAMPLE_RATE),
      PROJECT_SAMPLE_RATE,
      'FB Tone',
      { replaceFullTrack: true }
    );
    await fbEngine.play();
    expect(fallbackRef.proc?.onaudioprocess).toBeTypeOf('function');
    const fbOutL = new Float32Array(1024);
    const fbOutR = new Float32Array(1024);
    const fbSilentIn = new Float32Array(1024);
    fallbackRef.proc!.onaudioprocess!({
      inputBuffer: { numberOfChannels: 6, getChannelData: () => fbSilentIn },
      outputBuffer: { getChannelData: (c: number) => (c === 0 ? fbOutL : fbOutR) },
    });
    expect(measureSignalRms(fbOutL, 0.1, 0.9)).toBeGreaterThan(0.001);
    fbEngine.stop();
    await fbEngine.dispose();
  }, 30000);

  it('9. Equivalencia exacta muestra-a-muestra vs bloque (< 1e-12) en 44.1 / 48 / 96 kHz y transiciones dinámicas', () => {
    for (const sr of [44100, 48000, 96000]) {
      const N = 512;
      const input = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        input[i] =
          0.08 * Math.sin((2 * Math.PI * 3600 * i) / sr) +
          0.025 * Math.cos((2 * Math.PI * 11800 * i) / sr);
      }

      const recScalar = new ClarionXd5500RecordHeadStage(sr);
      const recBlock = new ClarionXd5500RecordHeadStage(sr);
      const recSOut = new Float64Array(N);
      const recBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);

      recScalar.updateDynamicHeadGeometry(0.84, 0.085, 0.16, false);
      recBlock.updateDynamicHeadGeometry(0.84, 0.085, 0.16, false);
      for (let i = 0; i < N; i++) recSOut[i] = recScalar.processRecordSample(input[i]);
      recBlock.processRecordBlock(input, recBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(recSOut[i] - recBOut[i])).toBeLessThan(1e-12);

      const pbScalar = new ClarionXd5500PlaybackHeadStage(sr);
      const pbBlock = new ClarionXd5500PlaybackHeadStage(sr);
      const pbSOut = new Float64Array(N);
      const pbBOut = new Float64Array(N);

      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);

      pbScalar.updateDynamicHeadGeometry(0.86, 0.082, 0.15, false, 1.5);
      pbBlock.updateDynamicHeadGeometry(0.86, 0.082, 0.15, false, 1.5);
      for (let i = 0; i < N; i++) pbSOut[i] = pbScalar.processPlaybackSample(input[i]);
      pbBOut.set(input);
      pbBlock.processPlaybackBlock(pbBOut, N);
      for (let i = 0; i < N; i++) expect(Math.abs(pbSOut[i] - pbBOut[i])).toBeLessThan(1e-12);
    }
  });

  it('10. Cero asignaciones de heap en tiempo real (etapas aisladas y kernel clarion-5500 completo)', () => {
    const sharedSpec = createClarionXd5500PhysicalHeadSpec();
    const recHead = new ClarionXd5500RecordHeadStage(PROJECT_SAMPLE_RATE, undefined, sharedSpec);
    const pbHead = new ClarionXd5500PlaybackHeadStage(PROJECT_SAMPLE_RATE, undefined, sharedSpec);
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

    const harness = createClarionHarness();
    const inBufs = [
      new Float32Array(128),
      new Float32Array(128),
      new Float32Array(128),
      new Float32Array(128),
    ];
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    harness.transport.pressPlay();
    for (let b = 0; b < 8; b++) {
      harness.kernel.processBlock({ inputs: inBufs, outputs: [outL, outR], blockSize: 128 });
    }
    typedAllocCount = 0;
    (globalThis as Record<string, unknown>).Float32Array = GuardedFloat32;
    (globalThis as Record<string, unknown>).Float64Array = GuardedFloat64;
    try {
      for (let b = 0; b < 32; b++) {
        harness.kernel.processBlock({ inputs: inBufs, outputs: [outL, outR], blockSize: 128 });
      }
      expect(typedAllocCount).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).Float32Array = OrigFloat32;
      (globalThis as Record<string, unknown>).Float64Array = OrigFloat64;
    }
  });
});
