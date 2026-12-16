import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import {
  CUTEC_MR402_HEAD_PROFILE,
  CutecMr402PlaybackHeadStage,
  CutecMr402RecordHeadStage,
  evaluateCutecMr402WallaceGapLoss,
} from '../../dsp/heads/CutecMr402HeadStage';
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
  CUTEC_MR402_CASSETTE_FORMAT,
  CUTEC_MR402_HARDWARE_CONFIG,
} from '../../machines/cutecMr402/CutecMr402Config';
import {
  CUTEC_MR402_BOUNCE_HF_COMPENSATION,
  CutecMr402System,
  createDefaultCutecMr402ExtensionState,
  createIdleCutecMr402Telemetry,
} from '../../machines/cutecMr402/CutecMr402System';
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

function makeSine(length: number, freqHz: number, amp: number, sampleRate = PROJECT_SAMPLE_RATE): Float32Array {
  const out = new Float32Array(length);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin(w * i);
  }
  return out;
}

function createCutecHarness(sampleRate = PROJECT_SAMPLE_RATE) {
  const len = getCassettePhysicalLengthMetersForFormat('C-60', CUTEC_MR402_CASSETTE_FORMAT);
  const cassette = createCassetteState({
    id: `cas-cutec-head-${Math.random().toString(36).slice(2, 7)}`,
    label: 'Cutec MR402 Head Probe',
    formulationId: 'tdk-sa',
    lengthCode: 'C-60',
    hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
  });
  const tape = new SparseTapeMedium(len, 0.09525, sampleRate, 4);
  const transport = new TransportEngine(
    len,
    CUTEC_MR402_HARDWARE_CONFIG.transport,
    CUTEC_MR402_CASSETTE_FORMAT,
    extractTransportControls(CUTEC_MR402_HARDWARE_CONFIG.controls)
  );
  const kernel = new Tascam244DspKernel(sampleRate, tape, transport, CUTEC_MR402_HARDWARE_CONFIG);
  const sys = kernel.getCutecMr402System()!;
  return { cassette, tape, transport, kernel, sys };
}

function createMockCutecAudioEngine(): AudioEngine {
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
    machineId: 'cutec-mr402',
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
    workletModuleUrl: '/mock/cutec-worklet.js',
  });
}

function recordViaCutecKernel(
  harness: ReturnType<typeof createCutecHarness>,
  statuses: ['play' | 'record' | 'send', 'play' | 'record' | 'send', 'play' | 'record' | 'send', 'play' | 'record' | 'send'],
  inputs: [Float32Array | null, Float32Array | null, Float32Array | null, Float32Array | null],
  totalSamples: number,
  recordLevel = 0.7,
  outputLevel = 0.75
): void {
  const { kernel, transport } = harness;
  const ext = createDefaultCutecMr402ExtensionState();
  for (let ch = 0; ch < 4; ch++) {
    ext.channels[ch].status = statuses[ch];
    ext.channels[ch].inputSource = 'line';
    ext.channels[ch].recordLevel = recordLevel;
    ext.channels[ch].outputLevel = outputLevel;
    ext.channels[ch].pan = 0;
  }
  ext.monitorMode = 'mixdown';
  ext.masterFader = 0.75;
  kernel.applyCutecMr402Extension(ext, true);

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

function playbackViaCutecKernel(
  harness: ReturnType<typeof createCutecHarness>,
  totalSamples: number,
  outputLevel = 0.75
): [Float32Array, Float32Array, Float32Array, Float32Array] {
  const { kernel, transport } = harness;
  const ext = createDefaultCutecMr402ExtensionState();
  for (let ch = 0; ch < 4; ch++) {
    ext.channels[ch].status = 'play';
    ext.channels[ch].outputLevel = outputLevel;
    ext.channels[ch].pan = 0;
  }
  ext.monitorMode = 'mixdown';
  ext.masterFader = 0.75;
  kernel.applyCutecMr402Extension(ext, true);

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

describe('CUTEC MR402 (1983) — Cabezal combinado Permalloy R/P + Integración C.A.S.E.', () => {
  it('1. Activación exclusiva para machineId === "cutec-mr402" sin afectar otras máquinas', () => {
    const harness = createCutecHarness();
    for (let ch = 0; ch < 4; ch++) {
      expect(harness.kernel.getCutecMr402RecordHeadStage(ch)).toBeInstanceOf(CutecMr402RecordHeadStage);
      expect(harness.kernel.getCutecMr402PlaybackHeadStage(ch)).toBeInstanceOf(CutecMr402PlaybackHeadStage);
      expect(harness.kernel.getTeac144RecordHeadStage(ch)).toBeNull();
      expect(harness.kernel.getTascam244RecordHeadStage(ch)).toBeNull();
      expect(harness.kernel.getFostex250RecordHeadStage(ch)).toBeNull();
      expect(harness.kernel.getYamahaMt44RecordHeadStage(ch)).toBeNull();
    }
  });

  it('2. Perfil físico verificado (Permalloy, borrado ferrita, 1983), campos PENDING nulos sin invención y aproximaciones marcadas', () => {
    expect(CUTEC_MR402_HEAD_PROFILE.manufacturer.value).toBe('CUTEC');
    expect(CUTEC_MR402_HEAD_PROFILE.manufacturer.certainty).toBe('VERIFIED');
    expect(CUTEC_MR402_HEAD_PROFILE.model.value).toBe('MR402');
    expect(CUTEC_MR402_HEAD_PROFILE.releaseYear.value).toBe(1983);
    expect(CUTEC_MR402_HEAD_PROFILE.recPlayCoreMaterial.value).toBe('Permalloy');
    expect(CUTEC_MR402_HEAD_PROFILE.recPlayCoreMaterial.certainty).toBe('VERIFIED');
    expect(CUTEC_MR402_HEAD_PROFILE.eraseHeadMaterial.value).toBe('Ferrite');
    expect(CUTEC_MR402_HEAD_PROFILE.nominalSpeedIps.value).toBeCloseTo(3.75, 6);
    expect(CUTEC_MR402_HEAD_PROFILE.nominalSpeedMetersPerSec.value).toBe(0.09525);
    expect(CUTEC_MR402_HEAD_PROFILE.nominalSpeedMetersPerSec.certainty).toBe('VERIFIED');
    expect(CUTEC_MR402_HEAD_PROFILE.tapeEqMicroseconds.value).toBe(70);
    expect(CUTEC_MR402_HEAD_PROFILE.noiseReductionArchitecture.certainty).toBe('VERIFIED');
    expect(CUTEC_MR402_HEAD_PROFILE.publishedSystemFrequencyResponseMaxHz.value).toBe(14000);
    expect(CUTEC_MR402_HEAD_PROFILE.publishedSystemSnrDb.value).toBe(54);

    // Todos los datos físicos no documentados deben permanecer PENDING y estrictamente null
    expect(CUTEC_MR402_HEAD_PROFILE.partNumber.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.partNumber.certainty).toBe('PENDING');
    expect(CUTEC_MR402_HEAD_PROFILE.documentedGapLengthMeters.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.documentedGapLengthMeters.certainty).toBe('PENDING');
    expect(CUTEC_MR402_HEAD_PROFILE.coilInductanceHenries.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.coilInductanceHenries.certainty).toBe('PENDING');
    expect(CUTEC_MR402_HEAD_PROFILE.dcResistanceOhms.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.dcResistanceOhms.certainty).toBe('PENDING');
    expect(CUTEC_MR402_HEAD_PROFILE.parasiticCapacitanceFarads.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.parasiticSelfResonanceHz.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.corePermeabilityAndComposition.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.eraseHeadGeometry.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.biasOscillatorFrequencyHz.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.isolatedHeadLossCurve.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.isolatedHeadBump.value).toBeNull();
    expect(CUTEC_MR402_HEAD_PROFILE.isolatedPhaseCurve.value).toBeNull();

    // Aproximaciones DSP explícitas + Config sincronizado sin perder PENDING en effectiveGapMeters
    expect(CUTEC_MR402_HEAD_PROFILE.prototypeEffectiveGapMeters.certainty).toBe('APPROXIMATION');
    expect(CUTEC_MR402_HEAD_PROFILE.recordCoreLossCornerHz.certainty).toBe('APPROXIMATION');
    expect(CUTEC_MR402_HEAD_PROFILE.playbackCoreLossCornerHz.certainty).toBe('APPROXIMATION');
    expect(CUTEC_MR402_HARDWARE_CONFIG.heads.effectiveGapMeters.value).toBeNull();
    expect(CUTEC_MR402_HARDWARE_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(CUTEC_MR402_HARDWARE_CONFIG.heads.prototypeGapMeters?.value).toBe(
      CUTEC_MR402_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    );

    // Independencia respecto a perfiles TEAC / TASCAM / Fostex / Yamaha
    expect(CUTEC_MR402_HEAD_PROFILE).not.toBe(TEAC_144_HEAD_60574550_PROFILE);
    expect(CUTEC_MR402_HEAD_PROFILE).not.toBe(TASCAM_244_HEAD_5600064600_PROFILE);
    expect(CUTEC_MR402_HEAD_PROFILE).not.toBe(FOSTEX_250_HEAD_PROFILE);
    expect(CUTEC_MR402_HEAD_PROFILE).not.toBe(YAMAHA_MT44_HEAD_PROFILE);
  });

  it('3. Velocidad física exacta 0.09525 m/s y geometría física compartida entre Record y Playback', () => {
    const recHead = new CutecMr402RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new CutecMr402PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    expect(recHead.getNominalSpeedMetersPerSec()).toBe(0.09525);
    expect(pbHead.getNominalSpeedMetersPerSec()).toBe(0.09525);
    expect(recHead.getPrototypeGapMeters()).toBe(pbHead.getPrototypeGapMeters());

    // Gap configurable reflejado tanto en Record como en Playback
    const customGap = 0.0000024;
    const recCustom = new CutecMr402RecordHeadStage(48000, { prototypeGapMeters: customGap });
    const pbCustom = new CutecMr402PlaybackHeadStage(48000, { prototypeGapMeters: customGap });
    expect(recCustom.getPrototypeGapMeters()).toBe(customGap);
    expect(pbCustom.getPrototypeGapMeters()).toBe(customGap);
    expect(pbCustom.getEffectiveGapNullHz()).toBeCloseTo(0.09525 / customGap, 1);
  });

  it('4. Comportamiento aislado del cabezal de grabación (unity DC/1 kHz, pérdidas HF núcleo, sensibilidad a velocidad y contacto)', () => {
    const recHead = new CutecMr402RecordHeadStage(PROJECT_SAMPLE_RATE);
    expect(recHead.processRecordSample(0.25)).toBeGreaterThan(0.2);

    recHead.reset();
    const g100 = measureGainAndPhase((x) => recHead.processRecordSample(x), 100);
    recHead.reset();
    const g1k = measureGainAndPhase((x) => recHead.processRecordSample(x), 1000);
    recHead.reset();
    const g14k = measureGainAndPhase((x) => recHead.processRecordSample(x), 14000);

    expect(Math.abs(g100.gainDb)).toBeLessThan(0.02);
    expect(Math.abs(g1k.gainDb)).toBeLessThan(0.02);
    expect(g14k.gainDb).toBeLessThan(-0.08);
    expect(g14k.gainDb).toBeGreaterThan(-0.7);

    // Linealidad estricta: sin saturación ni histéresis de cinta dentro del cabezal
    const lowAmp = measureGainAndPhase((x) => {
      recHead.reset();
      return recHead.processRecordSample(x);
    }, 1000, PROJECT_SAMPLE_RATE, 0.01);
    const highAmp = measureGainAndPhase((x) => {
      recHead.reset();
      return recHead.processRecordSample(x);
    }, 1000, PROJECT_SAMPLE_RATE, 0.45);
    expect(Math.abs(highAmp.gainDb - lowAmp.gainDb)).toBeLessThan(0.01);

    // Dependencia con velocidad y pérdida de contacto/espaciado
    const nominalCorner = recHead.getEffectiveRecordCornerHz();
    recHead.updateDynamicHeadGeometry(1.0, 0.09525 * 0.65, 0.25, true);
    expect(recHead.getEffectiveRecordCornerHz()).toBeLessThan(nominalCorner);
  });

  it('5. Pérdida de Wallace dependiente de frecuencia, velocidad, entrehierro configurable, espaciado y azimut', () => {
    const gap = CUTEC_MR402_HEAD_PROFILE.prototypeEffectiveGapMeters.value;
    expect(evaluateCutecMr402WallaceGapLoss(0.09525 / gap, gap, 0.09525)).toBeLessThan(1e-6);

    for (const sr of [44100, 48000, 96000]) {
      const pb = new CutecMr402PlaybackHeadStage(sr, {
        playbackCoreLossCornerHz: sr * 0.48,
      });
      // Confirmamos que Wallace gap-loss discreto sigue la curva analítica sin corte brusco en 14 kHz
      for (const f of [1000, 5000, 10000, 14000]) {
        pb.reset();
        const meas = measureGainAndPhase((x) => pb.processPlaybackSample(x), f, sr);
        const analyticalDb = 20 * Math.log10(evaluateCutecMr402WallaceGapLoss(f, gap, 0.09525));
        expect(Math.abs(meas.gainDb - analyticalDb)).toBeLessThan(0.35);
      }
    }

    // Gap mayor -> mayor caída en 14 kHz
    const pbNarrow = new CutecMr402PlaybackHeadStage(48000, { prototypeGapMeters: 1.4e-6 });
    const pbWide = new CutecMr402PlaybackHeadStage(48000, { prototypeGapMeters: 2.8e-6 });
    const narrow14k = measureGainAndPhase((x) => pbNarrow.processPlaybackSample(x), 14000, 48000);
    const wide14k = measureGainAndPhase((x) => pbWide.processPlaybackSample(x), 14000, 48000);
    expect(wide14k.gainDb).toBeLessThan(narrow14k.gainDb - 1.0);

    // Velocidad reducida y pérdida de espaciado bajan el nulo de Wallace efectivo
    const pbDyn = new CutecMr402PlaybackHeadStage(48000);
    const nominalNull = pbDyn.getEffectiveGapNullHz();
    pbDyn.updateDynamicHeadGeometry(1.0, 0.09525 * 0.5, 0, true, 0);
    expect(pbDyn.getEffectiveGapNullHz()).toBeCloseTo(nominalNull * 0.5, 1);

    pbDyn.updateDynamicHeadGeometry(1.0, 0.09525, 0.45, true, 0);
    expect(pbDyn.getEffectiveGapNullHz()).toBeLessThan(nominalNull * 0.7);

    // Azimut dinámico en CutecMr402PlaybackHeadStage y acoplador físico
    const coupler = new PhysicalTapeHeadCoupler(PROJECT_SAMPLE_RATE);
    const couplerCas = createCassetteState({
      id: 'cas-coupler-az',
      label: 'Azimuth Probe',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
    });
    coupler.configure({
      cassette: couplerCas,
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
      experimentalLab: { enabled: true, virtualAzimuthOffsetDeg: 0.25 },
    });
    expect(coupler.getAzimuthLossDb(0)).toBeGreaterThan(0);

    pbDyn.updateDynamicHeadGeometry(1.0, 0.09525, 0, true, 4.0);
    expect(pbDyn.getEffectiveAzimuthLossDb()).toBeGreaterThan(3.5);
    const az12k = measureGainAndPhase((x) => pbDyn.processPlaybackSample(x), 12000, 48000);
    expect(az12k.gainDb).toBeLessThan(-3.0);
  });

  it('6. Respuesta causal de amplitud, fase monótona sin latencia añadida y sin picos artificiales', () => {
    const rec = new CutecMr402RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pb = new CutecMr402PlaybackHeadStage(PROJECT_SAMPLE_RATE);

    // Cero latencia previa y respuesta causal instantánea al impulso
    const recImp = rec.processRecordSample(1);
    const pbImp = pb.processPlaybackSample(1);
    expect(recImp).toBeGreaterThan(0.5);
    expect(pbImp).toBeGreaterThan(0.4);

    // Fase causal (retardo de fase negativo monótono de 500 Hz -> 4 kHz -> 12 kHz)
    rec.reset();
    pb.reset();
    const freqs = [500, 2000, 6000, 12000];
    let prevPhase = 0;
    let prevGain = 0.5;
    for (const f of freqs) {
      pb.reset();
      const res = measureGainAndPhase((x) => pb.processPlaybackSample(x), f);
      expect(res.gainDb).toBeLessThanOrEqual(0.03); // Sin resonancia artificial
      expect(res.gainDb).toBeLessThanOrEqual(prevGain + 0.02);
      expect(res.phaseDeg).toBeLessThan(0);
      expect(res.phaseDeg).toBeLessThan(prevPhase);
      prevPhase = res.phaseDeg;
      prevGain = res.gainDb;
    }

    // Head bump opcional neutro por defecto (0 dB), configurable si se aporta medición
    const pbDefault = new CutecMr402PlaybackHeadStage(48000);
    const g52Default = measureGainAndPhase((x) => pbDefault.processPlaybackSample(x), 52, 48000);
    expect(Math.abs(g52Default.gainDb)).toBeLessThan(0.03);

    const pbWithBump = new CutecMr402PlaybackHeadStage(48000, { headBumpGainDb: 1.4, headBumpFreqHz: 52 });
    const g52WithBump = measureGainAndPhase((x) => pbWithBump.processPlaybackSample(x), 52, 48000);
    expect(g52WithBump.gainDb).toBeGreaterThan(1.1);
  });

  it('7. Compatibilidad con cinta Type II (TDK SA / 70 µs) en MagneticTapeStage sin duplicación y ausencia de NR', () => {
    const harness = createCutecHarness();
    expect(CUTEC_MR402_HARDWARE_CONFIG.heads.tapeEqMicroseconds.value).toBe(70);
    expect(CUTEC_MR402_HARDWARE_CONFIG.noiseReduction.system).toBe('none');
    expect(harness.kernel.isDbxEnabled()).toBe(false);
    harness.kernel.setDbxEnabled(true);
    expect(harness.kernel.isDbxEnabled()).toBe(false);

    // El cabezal aislado no aplica la curva 70 µs ni ruido de cinta; MagneticTapeStage sí conserva Type II 70 µs
    const tapeOnly = new MagneticTapeStage(PROJECT_SAMPLE_RATE, CUTEC_MR402_HARDWARE_CONFIG.tapeStage, 0);
    tapeOnly.configure('tdk-sa', 0.5, 1.0, 70);
    let maxNoise = 0;
    const recHead = new CutecMr402RecordHeadStage(PROJECT_SAMPLE_RATE);
    for (let i = 0; i < 2048; i++) {
      maxNoise = Math.max(maxNoise, Math.abs(recHead.processRecordSample(0)));
    }
    expect(maxNoise).toBe(0);

    const pbHead = new CutecMr402PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    let maxPbNoise = 0;
    for (let i = 0; i < 2048; i++) {
      maxPbNoise = Math.max(maxPbNoise, Math.abs(pbHead.processPlaybackSample(0)));
    }
    expect(maxPbNoise).toBe(0);
  });

  it('8. Grabación y reproducción en las 4 pistas físicas mediante CutecMr402System / Kernel', () => {
    const harness = createCutecHarness();
    const len = 16384;
    const sines: [Float32Array, Float32Array, Float32Array, Float32Array] = [
      makeSine(len, 440, 0.12),
      makeSine(len, 660, 0.12),
      makeSine(len, 990, 0.12),
      makeSine(len, 1320, 0.12),
    ];

    for (let t = 0; t < 4; t++) {
      harness.tape.eraseRange(t, 0, harness.tape.totalSamplesPerTrack, 0);
      harness.transport.seekToMeters(0);
      const statuses: ['play' | 'record', 'play' | 'record', 'play' | 'record', 'play' | 'record'] = [
        'play',
        'play',
        'play',
        'play',
      ];
      statuses[t] = 'record';
      const inArr: [Float32Array | null, Float32Array | null, Float32Array | null, Float32Array | null] = [
        null,
        null,
        null,
        null,
      ];
      inArr[t] = sines[t];
      recordViaCutecKernel(harness, statuses, inArr, len);
      expect(harness.tape.getAllocatedChunkCount(t)).toBeGreaterThan(0);
    }

    const played = playbackViaCutecKernel(harness, len);
    const freqs = [440, 660, 990, 1320];
    for (let t = 0; t < 4; t++) {
      expect(measureToneRms(played[t], freqs[t])).toBeGreaterThan(0.05);
    }
  });

  it('9. Grabación simultánea real en las 4 pistas y reproducción multicanal independiente', () => {
    const harness = createCutecHarness();
    const len = 16384;
    const freqs = [380, 710, 1150, 1720] as const;
    const inputs: [Float32Array, Float32Array, Float32Array, Float32Array] = [
      makeSine(len, freqs[0], 0.11),
      makeSine(len, freqs[1], 0.11),
      makeSine(len, freqs[2], 0.11),
      makeSine(len, freqs[3], 0.11),
    ];

    recordViaCutecKernel(harness, ['record', 'record', 'record', 'record'], inputs, len);
    const played = playbackViaCutecKernel(harness, len);

    for (let t = 0; t < 4; t++) {
      expect(measureToneRms(played[t], freqs[t])).toBeGreaterThan(0.045);
      const nonAdjacent = (t + 2) % 4;
      expect(measureToneRms(played[t], freqs[nonAdjacent])).toBeLessThan(0.002);
    }
  });

  it('10. Overdubbing y bouncing (SEND -> RECORD) preservando CUTEC_MR402_BOUNCE_HF_COMPENSATION fuera del cabezal', () => {
    const harness = createCutecHarness();
    const len = 16384;

    // Paso A: grabar 550 Hz + 7500 Hz en pista 1
    const baseTrack1 = makeSine(len, 550, 0.08);
    const hiTrack1 = makeSine(len, 7500, 0.04);
    for (let i = 0; i < len; i++) baseTrack1[i] += hiTrack1[i];
    recordViaCutecKernel(harness, ['record', 'play', 'play', 'play'], [baseTrack1, null, null, null], len);

    // Paso B: overdubbing en pista 2 manteniendo pista 1 en play
    harness.transport.seekToMeters(0);
    recordViaCutecKernel(
      harness,
      ['play', 'record', 'play', 'play'],
      [null, makeSine(len, 1100, 0.09), null, null],
      len
    );

    const afterOverdub = playbackViaCutecKernel(harness, len);
    expect(measureToneRms(afterOverdub[0], 550)).toBeGreaterThan(0.03);
    expect(measureToneRms(afterOverdub[1], 1100)).toBeGreaterThan(0.04);

    // Paso C: bounce SEND (pistas 1 y 2) -> RECORD (pista 4) con entrada viva 2200 Hz en canal 4
    harness.transport.seekToMeters(0);
    recordViaCutecKernel(
      harness,
      ['send', 'send', 'play', 'record'],
      [null, null, null, makeSine(len, 2200, 0.06)],
      len
    );
    expect(harness.sys.fillTelemetryData(createIdleCutecMr402Telemetry()).bounceHfCompensationActive).toBe(true);
    expect(CUTEC_MR402_BOUNCE_HF_COMPENSATION.gainDb).toBe(3.0);

    const afterBounce = playbackViaCutecKernel(harness, len);
    expect(measureToneRms(afterBounce[3], 550)).toBeGreaterThan(0.02);
    expect(measureToneRms(afterBounce[3], 1100)).toBeGreaterThan(0.02);
    expect(measureToneRms(afterBounce[3], 2200)).toBeGreaterThan(0.02);

    // Verificar que el cabezal aislado NO aplica el realce de bounce (+3 dB @ 5.2 kHz)
    const pbHead = new CutecMr402PlaybackHeadStage(PROJECT_SAMPLE_RATE);
    const pb5200 = measureGainAndPhase((x) => pbHead.processPlaybackSample(x), 5200);
    expect(pb5200.gainDb).toBeLessThanOrEqual(0.02);
  });

  it('11. Integración completa: WorkletProcessorCore (realtime), renderKernelOffline y todas las rutas directas de AudioEngine', async () => {
    // 11a. Realtime WorkletProcessorCore (inicializado vía AudioEngine real con nodo worklet)
    const engine = createMockCutecAudioEngine();
    const snap = engine.getSnapshot();
    expect(snap.session.machineId).toBe('cutec-mr402');

    // Reproducir realtime sobre motor / WorkletProcessorCore
    await engine.play();
    await new Promise((r) => setTimeout(r, 15));
    engine.stop();

    // 11b. OfflineRenderer
    const offCas = createCassetteState({
      id: 'cas-off',
      label: 'Cutec Offline Probe',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
    });
    const offSession = createInitialSessionForMachine({
      id: 'cutec-off',
      cassetteId: 'cas-off',
      machineId: 'cutec-mr402',
      sampleRate: PROJECT_SAMPLE_RATE,
    });
    const offTape = new SparseTapeMedium(offCas.totalLengthMeters, 0.09525, PROJECT_SAMPLE_RATE, 4);
    const offTr = new TransportEngine(
      offCas.totalLengthMeters,
      CUTEC_MR402_HARDWARE_CONFIG.transport,
      CUTEC_MR402_CASSETTE_FORMAT,
      extractTransportControls(CUTEC_MR402_HARDWARE_CONFIG.controls)
    );
    const offKernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, offTape, offTr, CUTEC_MR402_HARDWARE_CONFIG);
    offKernel.applyCutecMr402Extension(offSession.machineExtensions!['cutec-mr402']!, true);
    const recHead = new CutecMr402RecordHeadStage(PROJECT_SAMPLE_RATE);
    for (let i = 0; i < 4096; i++) {
      offTape.writeSample(0, i, recHead.processRecordSample(0.08 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE)));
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

    // 11c. AudioEngine rutas directas: pre-print demo, importFloat32ToTrack, importExternalMixdownToTrackPair,
    // bounceTracks, createPermanentReferenceCassetteBundle, executeTapeTransfer
    // Pre-print demo inicializa pista 1 con audio impreso por el cabezal Cutec MR402
    engine.resetToDemoCassette();
    expect(engine.hasChannelRecordedAudio(0)).toBe(true);

    // Verificar referencia permanente Cutec MR402 con cabezal Cutec aplicado
    const refBundle = engine.createPermanentReferenceCassetteBundle('cutec-mr402');
    expect(refBundle.state.recordedEqMicroseconds).toBe(70);
    expect(refBundle.state.recordedNrSystem).toBe('none');
    expect(refBundle.state.recordedSpeedMetersPerSec).toBe(0.09525);
    expect(refBundle.chunks.length).toBeGreaterThan(0);

    // Insertar cassette en blanco para probar importación directa y bounce hacia pista 4 libre
    engine.insertNewBlankCassette({ label: 'Cutec Head Bounce Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });

    // Import directo de audio a pista 1 e importación mixdown estéreo a pistas 1/2
    const impSig = makeSine(8192, 650, 0.25, PROJECT_SAMPLE_RATE);
    engine.importFloat32ToTrack(0, impSig, PROJECT_SAMPLE_RATE, 'Cutec Head Import', { replaceFullTrack: true });
    expect(engine.hasChannelRecordedAudio(0)).toBe(true);

    const mixRendered = engine.renderStereoMixdown('Cutec Export Para Import');
    const mixImportRes = engine.importExternalMixdownToTrackPair(mixRendered.externalSupport, '1-2');
    expect(mixImportRes.tracksWritten).toEqual([1, 2]);

    // Bounce Tracks en AudioEngine (SEND tracks 0/1 -> RECORD track 3)
    const bounceRes = engine.bounceTracks([0, 1], 3);
    expect(bounceRes.ok).toBe(true);
    expect(engine.hasChannelRecordedAudio(3)).toBe(true);

    // Transferencia entre decks pasando por la cadena Cutec MR402
    const xferRes = engine.executeTapeTransfer('line-outs-direct', {
      targetMachineId: 'cutec-mr402',
      label: 'Cutec Transfer Test',
      mountResult: false,
    });
    expect(xferRes.ok).toBe(true);
    await engine.dispose();

    // 11d. ScriptProcessor fallback (cuando AudioWorklet falla) procesa Cutec MR402 sin errores
    const fallbackRef: { proc: { onaudioprocess: ((ev: unknown) => void) | null } | null } = {
      proc: null,
    };
    const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
    const fbCtx = {
      sampleRate: PROJECT_SAMPLE_RATE,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: { addModule: async () => { throw new Error('Worklet unavailable'); } },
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
      machineId: 'cutec-mr402',
      createAudioContext: () => fbCtx as unknown as AudioContext,
    });
    fbEngine.insertNewBlankCassette({ label: 'Cutec FB', formulationId: 'tdk-sa', lengthCode: 'C-60' });
    fbEngine.importFloat32ToTrack(0, makeSine(8192, 880, 0.2, PROJECT_SAMPLE_RATE), PROJECT_SAMPLE_RATE, 'FB Tone', {
      replaceFullTrack: true,
    });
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

  it('12. Referencia orientativa global del sistema (~14 kHz utilizable sin muro artificial en el cabezal y piso de ruido ~54 dB)', () => {
    const harness = createCutecHarness();
    const sr = PROJECT_SAMPLE_RATE;
    const len = Math.floor(sr * 0.4);

    // Pista 1: tono 1 kHz a 0 VU; Pista 2: tono 14 kHz moderado; Pista 3: silencio para medir piso de ruido
    recordViaCutecKernel(
      harness,
      ['record', 'record', 'record', 'play'],
      [makeSine(len, 1000, NOMINAL_0VU_INTERNAL, sr), makeSine(len, 14000, NOMINAL_0VU_INTERNAL * 0.35, sr), new Float32Array(len), null],
      len
    );
    const played = playbackViaCutecKernel(harness, len);
    const rms1k = measureToneRms(played[0], 1000, sr);
    const rms14k = measureToneRms(played[1], 14000, sr);
    const rmsNoise = measureSignalRms(played[2], 0.35, 0.85);

    const snrDb = 20 * Math.log10(Math.max(1e-9, rms1k) / Math.max(1e-9, rmsNoise));
    expect(snrDb).toBeGreaterThan(46);
    expect(snrDb).toBeLessThan(64);
    expect(rms14k).toBeGreaterThan(0.01);
  });

  it('13. Equivalencia exacta muestra-a-muestra vs bloque (< 1e-12) en 44.1 / 48 / 96 kHz y transiciones dinámicas', () => {
    for (const sr of [44100, 48000, 96000]) {
      const N = 512;
      const input = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        input[i] =
          0.08 * Math.sin((2 * Math.PI * 3600 * i) / sr) +
          0.025 * Math.cos((2 * Math.PI * 11800 * i) / sr);
      }

      const recScalar = new CutecMr402RecordHeadStage(sr);
      const recBlock = new CutecMr402RecordHeadStage(sr);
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

      const pbScalar = new CutecMr402PlaybackHeadStage(sr);
      const pbBlock = new CutecMr402PlaybackHeadStage(sr);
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

  it('14. Cero asignaciones de heap en tiempo real (etapas aisladas y kernel cutec-mr402 completo)', () => {
    const recHead = new CutecMr402RecordHeadStage(PROJECT_SAMPLE_RATE);
    const pbHead = new CutecMr402PlaybackHeadStage(PROJECT_SAMPLE_RATE);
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

    const harness = createCutecHarness();
    const inBufs = [new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128)];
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

  it('15. Cero cambios y cero instanciación de CutecMr402HeadStage en los otros 7 modelos', () => {
    const otherMachines: readonly MachineId[] = [
      'teac-144',
      'tascam-244',
      'tascam-246',
      'fostex-250',
      'fostex-x15',
      'clarion-5500',
      'yamaha-mt44',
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
        expect(kernel.getCutecMr402RecordHeadStage(ch)).toBeNull();
        expect(kernel.getCutecMr402PlaybackHeadStage(ch)).toBeNull();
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
});
