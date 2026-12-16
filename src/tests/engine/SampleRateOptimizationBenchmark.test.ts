import { describe, expect, it, vi } from 'vitest';
import {
  getSessionSampleRateInfo,
  PROJECT_INTERNAL_FORMAT,
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resampleFloat32Sinc,
  resolveSessionSampleRate,
  type SessionSampleRate,
} from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { serializeTapeMediumToChunks } from '../../cassette/CassetteLibrary';
import { BiquadFilter } from '../../dsp/filters/BiquadFilter';
import {
  BossDm2DelayDsp,
  YamahaSpx90Dsp,
} from '../../dsp/effects/DelayReverbRackProcessors';
import { StudioCompressorDsp } from '../../dsp/effects/DynamicsProcessors';
import { GelosoG257TapeDsp } from '../../dsp/effects/GelosoG257TapeProcessor';
import { GelosoG257TubeAmpDsp } from '../../dsp/effects/GelosoG257TubeAmpProcessor';
import { LineTransformerDsp } from '../../dsp/effects/LineTransformerProcessor';
import { DEFAULT_REEL_TAPE_PARAMS, ReelTapeMachinesDsp } from '../../dsp/effects/ReelTapeMachinesProcessor';
import { Console3BandEqDsp, SvfFilterDsp } from '../../dsp/effects/SaturationFilterModProcessors';
import {
  ensureBuiltinUniversalProcessorsRegistered,
  getDefaultParamsForProcessor,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { DbxTypeIIDecoder, DbxTypeIIEncoder } from '../../dsp/noise-reduction/DbxTypeII';
import { DolbyBDecoder, DolbyBEncoder } from '../../dsp/noise-reduction/DolbyB';
import { DolbyCDecoder, DolbyCEncoder } from '../../dsp/noise-reduction/DolbyC';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  createInitialPerformanceStats,
  PerformanceInstrumentationTracker,
} from '../../engine/PerformanceInstrumentation';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import {
  createDefaultUniversalRoutingConfig,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import {
  createDefaultMixdownExportConfig,
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  encodeMasterAudioForExport,
  exportMixdownFromMaster,
  shouldApplyDitherForConfig,
} from '../../session/MixdownExporter';
import {
  createInitialSessionForMachine,
  normalizeLoadedSession,
} from '../../session/Session';

function createMockWebAudioEnv(opts: {
  hardwareRate: number;
  allowSampleRateRequest?: boolean;
  failWorklet?: boolean;
}) {
  let activeWorkletCore: WorkletProcessorCore | null = null;
  let scriptProcessorNode: {
    onaudioprocess: ((ev: { inputBuffer: AudioBuffer; outputBuffer: AudioBuffer }) => void) | null;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  } | null = null;
  const createdSampleRates: number[] = [];

  const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });

  const createCtx = (options?: AudioContextOptions): AudioContext => {
    const requested = options?.sampleRate;
    const effective =
      opts.allowSampleRateRequest !== false && typeof requested === 'number'
        ? requested
        : opts.hardwareRate;
    createdSampleRates.push(effective);
    const ctxObj = {
      sampleRate: effective,
      baseLatency: 128 / effective,
      outputLatency: 256 / effective,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: {
        addModule: vi.fn(async () => {
          if (opts.failWorklet) throw new Error('Simulated worklet failure');
        }),
      },
      resume: vi.fn(async () => {
        ctxObj.state = 'running';
      }),
      close: vi.fn(async () => {
        ctxObj.state = 'closed';
      }),
      createChannelMerger: vi.fn(() => mockNode()),
      createGain: vi.fn(() => mockNode()),
      createScriptProcessor: vi.fn(() => {
        scriptProcessorNode = {
          onaudioprocess: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        return scriptProcessorNode;
      }),
    };
    return ctxObj as unknown as AudioContext;
  };

  const createWorkletNode = (ctx: AudioContext) => {
    const node = {
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          activeWorkletCore?.handleMessage(data);
        },
      },
      onprocessorerror: null as ((ev: Event) => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    activeWorkletCore = new WorkletProcessorCore(ctx.sampleRate, (outbound) => {
      node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    return node as unknown as AudioWorkletNode;
  };

  return {
    createCtx,
    createWorkletNode,
    getWorkletCore: () => activeWorkletCore,
    getScriptProcessorNode: () => scriptProcessorNode,
    getCreatedSampleRates: () => createdSampleRates,
  };
}

function estimateFreqZeroCrossing(buf: Float32Array, sr: number, startOffset = 2048): number {
  let crossings = 0;
  let first = -1;
  let last = -1;
  for (let i = Math.max(1, startOffset); i < buf.length; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) {
      const frac = -buf[i - 1] / Math.max(1e-12, buf[i] - buf[i - 1]);
      const p = i - 1 + frac;
      if (first < 0) first = p;
      last = p;
      crossings++;
    }
  }
  if (crossings <= 1 || last <= first) return 0;
  return ((crossings - 1) * sr) / (last - first);
}

function computeRms(buf: ArrayLike<number>, start = 0, end = buf.length): number {
  let sum = 0;
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  if (e <= s) return 0;
  for (let i = s; i < e; i++) {
    const v = buf[i];
    sum += v * v;
  }
  return Math.sqrt(sum / (e - s));
}

function computeDftBinMag(buf: ArrayLike<number>, sampleRate: number, freqHz: number, start: number, len: number): number {
  let re = 0;
  let im = 0;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < len; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (len - 1)));
    const x = buf[start + i] * hann;
    const phi = omega * i;
    re += x * Math.cos(phi);
    im -= x * Math.sin(phi);
  }
  return (2 * Math.hypot(re, im)) / (len * 0.5);
}

function createFakeAudioBuffer(ch0: Float32Array, ch1: Float32Array, sr: number): AudioBuffer {
  return {
    sampleRate: sr,
    length: ch0.length,
    numberOfChannels: 2,
    duration: ch0.length / sr,
    getChannelData: (idx: number) => (idx === 0 ? ch0 : ch1),
    copyFromChannel: vi.fn(),
    copyToChannel: vi.fn(),
  } as unknown as AudioBuffer;
}

function readWavHeaderAndLeft24(input: ArrayBuffer | Uint8Array): { sampleRate: number; bitDepth: number; left: Float32Array } {
  const dv =
    input instanceof Uint8Array
      ? new DataView(input.buffer, input.byteOffset, input.byteLength)
      : new DataView(input);
  const sampleRate = dv.getUint32(24, true);
  const bitDepth = dv.getUint16(34, true);
  const numChannels = dv.getUint16(22, true);
  const dataBytes = dv.getUint32(40, true);
  const bytesPerSample = bitDepth / 8;
  const frameBytes = Math.max(1, bytesPerSample * numChannels);
  const frames = Math.floor(dataBytes / frameBytes);
  const left = new Float32Array(frames);
  if (bitDepth === 24) {
    let off = 44;
    for (let i = 0; i < frames; i++) {
      let s = dv.getUint8(off) | (dv.getUint8(off + 1) << 8) | (dv.getUint8(off + 2) << 16);
      if (s & 0x800000) s |= ~0xffffff;
      left[i] = s / 0x800000;
      off += frameBytes;
    }
  }
  return { sampleRate, bitDepth, left };
}

function readFlacSampleRate(bytes: Uint8Array): number {
  if (bytes.length < 22) return 0;
  return (bytes[18] << 12) | (bytes[19] << 4) | (bytes[20] >> 4);
}

describe('Etapa 7 — Benchmarks comparativos, SRC nativo, compatibilidad 44.1/48 kHz y calidad DSP', () => {
  it('1. Ejecución nativa (SRC = 0) en AudioWorklet y fallback vs SRC controlado cuando el hardware impone tasa distinta', async () => {
    for (const rate of [44100, 48000] as const) {
      // A) AudioWorklet native match
      const wkEnv = createMockWebAudioEnv({ hardwareRate: rate, allowSampleRateRequest: true });
      const engineWk = new AudioEngine(undefined, {
        machineId: 'tascam-244',
        createAudioContext: wkEnv.createCtx,
        createWorkletNode: wkEnv.createWorkletNode,
      });
      await engineWk.createNewSession({ sampleRate: rate, seedDemo: false });
      await engineWk.ensureAudioContext();
      await engineWk.play();

      const core = wkEnv.getWorkletCore()!;
      expect(core.isIdentitySampleRate()).toBe(true);
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      const in0 = new Float32Array(128);
      for (let b = 0; b < 40; b++) {
        core.process([in0, in0], outL, outR, 128);
      }
      const wkStats = engineWk.getAudioBackendStatus();
      expect(wkStats.deviceSampleRate).toBe(rate);
      expect(wkStats.projectSampleRate).toBe(rate);
      expect(wkStats.srcActive).toBe(false);
      expect(wkStats.sampleRateMismatchWarning).toBeNull();
      expect(wkStats.inputSrcConversions).toBe(0);
      expect(wkStats.outputSrcConversions).toBe(0);
      await engineWk.dispose();

      // B) ScriptProcessor fallback native match
      const fbEnv = createMockWebAudioEnv({
        hardwareRate: rate,
        allowSampleRateRequest: true,
        failWorklet: true,
      });
      const engineFb = new AudioEngine(undefined, {
        machineId: 'tascam-244',
        createAudioContext: fbEnv.createCtx,
      });
      await engineFb.createNewSession({ sampleRate: rate, seedDemo: false });
      await engineFb.ensureAudioContext();
      expect(engineFb.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
      await engineFb.play();

      const spNode = fbEnv.getScriptProcessorNode()!;
      const bs = 1024;
      const inL = new Float32Array(bs);
      const inR = new Float32Array(bs);
      const fbOutL = new Float32Array(bs);
      const fbOutR = new Float32Array(bs);
      for (let b = 0; b < 8; b++) {
        spNode.onaudioprocess?.({
          inputBuffer: createFakeAudioBuffer(inL, inR, rate),
          outputBuffer: createFakeAudioBuffer(fbOutL, fbOutR, rate),
        });
      }
      const fbStats = engineFb.getAudioBackendStatus();
      expect(fbStats.deviceSampleRate).toBe(rate);
      expect(fbStats.projectSampleRate).toBe(rate);
      expect(fbStats.srcActive).toBe(false);
      expect(fbStats.inputSrcConversions).toBe(0);
      expect(fbStats.outputSrcConversions).toBe(0);
      await engineFb.dispose();
    }

    // C) Mismatch detection + controlled SRC + explicit blocked-while-active conversion
    const mismatchEnv = createMockWebAudioEnv({
      hardwareRate: 48000,
      allowSampleRateRequest: false,
    });
    const engineMm = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: mismatchEnv.createCtx,
      createWorkletNode: mismatchEnv.createWorkletNode,
    });
    await engineMm.createNewSession({ sampleRate: 44100, seedDemo: false });
    const toneShort = new Float32Array(22050);
    for (let i = 0; i < toneShort.length; i++) {
      toneShort[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * i) / 44100);
    }
    engineMm.importFloat32ToTrack(0, toneShort, 44100, 'ShortTake');
    await engineMm.ensureAudioContext();
    await engineMm.play();

    const coreMm = mismatchEnv.getWorkletCore()!;
    const bufL = new Float32Array(128);
    const bufR = new Float32Array(128);
    for (let b = 0; b < 40; b++) {
      coreMm.process([new Float32Array(128), new Float32Array(128)], bufL, bufR, 128);
    }
    const mmStats = engineMm.getAudioBackendStatus();
    expect(mmStats.deviceSampleRate).toBe(48000);
    expect(mmStats.projectSampleRate).toBe(44100);
    expect(mmStats.srcActive).toBe(true);
    expect(mmStats.sampleRateMismatchWarning).toContain('48000 Hz');
    expect(mmStats.inputSrcConversions).toBeGreaterThan(0);
    expect(mmStats.outputSrcConversions).toBeGreaterThan(0);

    // Blocked while playing
    const blockedRes = await engineMm.changeSessionSampleRate(48000);
    expect(blockedRes.ok).toBe(false);
    expect(engineMm.getSnapshot().session.sampleRate).toBe(44100);

    // Explicit offline conversion when stopped aligns session cleanly to 48 kHz native
    engineMm.stop();
    const okRes = await engineMm.changeSessionSampleRate(48000, { createBackupCassette: false });
    expect(okRes.ok).toBe(true);
    expect(okRes.sampleRate).toBe(48000);
    expect(engineMm.getAudioBackendStatus().srcActive).toBe(false);
    expect(engineMm.getAudioBackendStatus().inputSrcConversions).toBe(0);
    await engineMm.dispose();
  }, 20000);

  it('2. Benchmark sostenido >10 s (4 pistas + FX Rack + automatización): 44.1 kHz PERFORMANCE vs 48 kHz REFERENCE', () => {
    ensureBuiltinUniversalProcessorsRegistered();
    const durationSec = 12;
    const blockSize = 128;

    const runSustainedBenchmark = (sampleRate: SessionSampleRate) => {
      const session = createInitialSessionForMachine({
        id: `bench-${sampleRate}`,
        cassetteId: `cas-bench-${sampleRate}`,
        machineId: 'tascam-246',
        sampleRate,
      });
      const hw = resolveMachineHardwareConfig('tascam-246').hardwareConfig;
      const routing = createDefaultUniversalRoutingConfig(hw.capabilities);
      const masterSlot = routing.processorSlots.find((s) => s.id === 'slot-master-sat') ?? routing.processorSlots[0];
      masterSlot.processorType = 'case-reel-tape';
      masterSlot.bypassed = false;
      masterSlot.params = { ...DEFAULT_REEL_TAPE_PARAMS };

      const revSlot = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb') ?? routing.processorSlots[1];
      revSlot.processorType = 'yamaha-spx90';
      revSlot.bypassed = false;
      revSlot.params = getDefaultParamsForProcessor('yamaha-spx90');

      const limSlot = routing.processorSlots.find((s) => s.id === 'slot-master-3') ?? routing.processorSlots[2];
      limSlot.processorType = 'brickwall-limiter';
      limSlot.bypassed = false;
      limSlot.params = getDefaultParamsForProcessor('brickwall-limiter');

      const eqSlot = routing.processorSlots.find((s) => s.id === 'slot-master-eq');
      if (eqSlot) {
        eqSlot.processorType = 'console-3band-eq';
        eqSlot.bypassed = false;
        eqSlot.params = { ...getDefaultParamsForProcessor('console-3band-eq'), lowGainDb: 2.0, highGainDb: 1.5 };
      }

      const tape = new SparseTapeMedium(85.725, 0.047625, sampleRate, 4);
      const totalSamples = durationSec * sampleRate;
      const chunkBuf = new Float32Array(totalSamples);
      for (let t = 0; t < 4; t++) {
        const f = 110 * (t + 1);
        for (let i = 0; i < totalSamples; i++) {
          chunkBuf[i] = 0.16 * Math.sin((2 * Math.PI * f * i) / sampleRate);
        }
        tape.writeBlock(t, 0, chunkBuf, chunkBuf.length);
      }

      session.mixer.channels.forEach((ch, idx) => {
        ch.inputSelect = 'tape';
        ch.fader = 0.78;
        ch.auxMode = 'post';
        ch.auxGain = 0.35;
        ch.busLAssign = idx % 2 === 0 ? 1 : 'off';
        ch.busRAssign = idx % 2 === 1 ? 2 : 'off';
      });
      session.mixer.masterFader = 0.85;

      const transport = new TransportEngine(85.725, hw.transport, hw.cassette.defaultFormatSpec);
      const kernel = new Tascam244DspKernel(sampleRate, tape, transport, hw);
      kernel.setUniversalRoutingConfig(routing);
      kernel.setAuxReturnGain(0.55);
      session.mixer.channels.forEach((ch, i) => kernel.setChannelState(i, ch, true));
      kernel.setMasterFader(0.85, true);
      kernel.setAutomationState({
        version: 1,
        enabled: true,
        globalMode: 'read',
        lanes: [
          {
            id: 'lane-ch1-fader',
            target: 'ch:1:fader',
            label: 'CH 1 Fader',
            min: 0,
            max: 1,
            defaultValue: 0.72,
            unit: '',
            mode: 'read',
            points: [
              { id: 'p0', positionMeters: 0, value: 0.72 },
              { id: 'p1', positionMeters: 0.6, value: 0.85 },
            ],
          },
          {
            id: 'lane-master-fader',
            target: 'master:fader',
            label: 'Master Fader',
            min: 0,
            max: 1,
            defaultValue: 0.82,
            unit: '',
            mode: 'read',
            points: [
              { id: 'm0', positionMeters: 0, value: 0.82 },
              { id: 'm1', positionMeters: 0.6, value: 0.9 },
            ],
          },
        ],
      });
      transport.pressPlay();

      const tracker = new PerformanceInstrumentationTracker(sampleRate, 'balanced', true);
      const inArr = [new Float32Array(blockSize), new Float32Array(blockSize), new Float32Array(blockSize), new Float32Array(blockSize)];
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const blocks = Math.floor(totalSamples / blockSize);

      // Warm-up JIT before timing
      for (let w = 0; w < 64; w++) {
        kernel.processBlock({ inputs: inArr, outputs: [outL, outR], blockSize });
      }

      const heapBefore = typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
        ? process.memoryUsage().heapUsed
        : 0;
      const wallStart = performance.now();
      for (let b = 0; b < blocks; b++) {
        const t0 = performance.now();
        kernel.processBlock({ inputs: inArr, outputs: [outL, outR], blockSize });
        const dt = performance.now() - t0;
        tracker.recordBlock(dt, blockSize, 1, 0, 4);
      }
      const wallMs = performance.now() - wallStart;
      const heapAfter = typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
        ? process.memoryUsage().heapUsed
        : 0;

      const stats = createInitialPerformanceStats(sampleRate, 'balanced', true);
      tracker.fillSnapshot(stats);
      return {
        sampleRate,
        blocks,
        wallMs,
        avgBlockMs: stats.avgBlockMs,
        p95BlockMs: stats.p95BlockMs,
        maxBlockMs: stats.maxBlockMs,
        cpuLoadPercent: stats.cpuLoadPercent,
        overrunCount: stats.overrunCount,
        heapDeltaKb: (heapAfter - heapBefore) / 1024,
        outPeak: Math.max(Math.abs(outL[0]), Math.abs(outR[0])),
      };
    };

    const res48 = runSustainedBenchmark(48000);
    const res44 = runSustainedBenchmark(44100);

    console.log(
      '[BENCHMARK 12s 4-track+FX+Auto]',
      JSON.stringify({ r44100: res44, r48000: res48 })
    );

    expect(res44.blocks).toBe(Math.floor((durationSec * 44100) / blockSize));
    expect(res48.blocks).toBe(Math.floor((durationSec * 48000) / blockSize));
    expect(res44.blocks).toBeLessThan(res48.blocks);
    expect(res44.wallMs).toBeGreaterThan(0);
    expect(res48.wallMs).toBeGreaterThan(0);
    expect(res44.cpuLoadPercent).toBeLessThan(100);
    expect(res48.cpuLoadPercent).toBeLessThan(100);
  }, 30000);

  it('3. ReelTapeMachinesDsp.configure() en estado estable no asigna objetos ni strings en heap', () => {
    const reel = new ReelTapeMachinesDsp(44100, DEFAULT_REEL_TAPE_PARAMS);
    const cfg = { ...DEFAULT_REEL_TAPE_PARAMS };
    const dryRef = { left: 0, right: 0 };
    const wetOut = { left: 0, right: 0 };

    // Extended JIT warmup so V8 finishes tier-up before steady-state pass
    for (let i = 0; i < 20000; i++) {
      reel.configure(cfg, false);
      if ((i & 63) === 0) {
        reel.process(0.05, 0.05, dryRef, wetOut);
      }
    }
    (globalThis as { gc?: () => void }).gc?.();

    const batchDeltas: number[] = [];
    const t0 = performance.now();
    for (let round = 0; round < 5; round++) {
      const b0 = process.memoryUsage().heapUsed;
      for (let i = 0; i < 10000; i++) {
        reel.configure(cfg, false);
      }
      const b1 = process.memoryUsage().heapUsed;
      batchDeltas.push(Math.max(0, b1 - b0));
    }
    const elapsedMs = performance.now() - t0;
    const minSteadyHeapDeltaBytes = Math.min(...batchDeltas);

    console.log(
      '[BENCHMARK ReelTape.configure 5x10000]',
      JSON.stringify({ elapsedMs, minSteadyHeapDeltaBytes, batchDeltas })
    );

    expect(elapsedMs).toBeLessThan(100);
    expect(minSteadyHeapDeltaBytes).toBeLessThan(64 * 1024);
  });

  it('4. Rutas idle/bypassed en UniversalRoutingEngine consumen significativamente menos CPU que cadenas estéreo activas', () => {
    ensureBuiltinUniversalProcessorsRegistered();
    const blockSize = 128;
    const blocks = 2500;
    const hw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;

    const benchRouting = (bypassed: boolean) => {
      const cfg = createDefaultUniversalRoutingConfig(hw.capabilities);
      const eqSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-eq')!;
      eqSlot.processorType = 'line-transformer';
      eqSlot.bypassed = bypassed;
      eqSlot.params = getDefaultParamsForProcessor('line-transformer');

      const satSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
      satSlot.processorType = 'case-reel-tape';
      satSlot.bypassed = bypassed;
      satSlot.params = getDefaultParamsForProcessor('case-reel-tape');

      const m3Slot = cfg.processorSlots.find((s) => s.id === 'slot-master-3')!;
      m3Slot.processorType = 'yamaha-spx90';
      m3Slot.bypassed = bypassed;
      m3Slot.params = getDefaultParamsForProcessor('yamaha-spx90');

      const engine = new UniversalRoutingEngine(44100, hw.capabilities, cfg);

      const workL = new Float32Array(blockSize);
      const workR = new Float32Array(blockSize);
      const fillSignal = () => {
        for (let i = 0; i < blockSize; i++) {
          const s = bypassed ? 0 : 0.08 * Math.sin((2 * Math.PI * 440 * i) / 44100);
          workL[i] = s;
          workR[i] = s;
        }
      };

      for (let w = 0; w < 50; w++) {
        fillSignal();
        engine.processMasterChainBlock(workL, workR, blockSize);
      }

      const t0 = performance.now();
      for (let b = 0; b < blocks; b++) {
        fillSignal();
        engine.processMasterChainBlock(workL, workR, blockSize);
      }
      return performance.now() - t0;
    };

    const activeMs = benchRouting(false);
    const bypassedMs = benchRouting(true);

    console.log(
      '[BENCHMARK Bypassed vs Active Chain x2500 blocks]',
      JSON.stringify({ bypassedMs, activeMs, speedupRatio: activeMs / Math.max(0.001, bypassedMs) })
    );

    expect(bypassedMs).toBeLessThan(activeMs * 0.4);
  });

  it('5. Compatibilidad 44.1 kHz vs 48 kHz en las 7 máquinas y módulos DSP críticos (filtros, retardos, LFO, NR, Geloso, Trafo, Cinta)', async () => {
    const machines: MachineId[] = [
      'tascam-244',
      'tascam-246',
      'teac-144',
      'fostex-250',
      'fostex-x15',
      'yamaha-mt44',
      'clarion-5500',
    ];

    for (const mId of machines) {
      for (const sr of [44100, 48000] as const) {
        const env = createMockWebAudioEnv({ hardwareRate: sr, allowSampleRateRequest: true });
        const engine = new AudioEngine(undefined, {
          machineId: mId,
          createAudioContext: env.createCtx,
          createWorkletNode: env.createWorkletNode,
        });
        await engine.createNewSession({ sampleRate: sr });

        const halfSec = Math.round(sr * 0.4);
        const s0 = new Float32Array(halfSec);
        for (let i = 0; i < halfSec; i++) {
          s0[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * i) / sr);
        }
        engine.importFloat32ToTrack(0, s0, sr, `Tone-${mId}-${sr}`);

        if (mId === 'fostex-x15') {
          engine.updateFostexX15Extension((ext) => ({
            ...ext,
            phonesLevel: 0.85,
            monmix: [
              { trackNumber: 1, gain: 0.85, pan: 0 },
              ext.monmix[1],
              ext.monmix[2],
              ext.monmix[3],
            ],
          }));
        } else if (mId === 'yamaha-mt44') {
          engine.updateYamahaMt44Extension((ext) => {
            const mm30 = (ext.mm30 ?? {}) as {
              masterFader?: number;
              channels?: Array<Record<string, unknown>>;
            };
            const channels = Array.isArray(mm30.channels)
              ? mm30.channels.map((c, idx) =>
                  idx === 0 ? { ...c, inputSource: 'tape', fader: 0.85, pan: 0 } : c
                )
              : [];
            return {
              ...ext,
              mt44: {
                ...ext.mt44,
                tracks: ext.mt44.tracks.map((t, idx) =>
                  idx === 0 ? { ...t, mode: 'play' as const } : t
                ) as typeof ext.mt44.tracks,
              },
              mm30: { ...mm30, masterFader: 0.85, channels },
            };
          });
        } else if (mId === 'clarion-5500') {
          engine.updateClarion5500Extension((ext) => ({
            ...ext,
            xd5500: {
              ...ext.xd5500,
              channels: ext.xd5500.channels.map((c, idx) =>
                idx === 0 ? { ...c, mode: 'play' as const, inputOutputLevel: 0.85 } : c
              ) as typeof ext.xd5500.channels,
            },
            xa5500: {
              ...ext.xa5500,
              masterLevel: 0.85,
              channels: ext.xa5500.channels.map((c, idx) =>
                idx === 0 ? { ...c, inputSource: 'xd-tape' as const, fader: 0.85, pan: 0 } : c
              ) as typeof ext.xa5500.channels,
            },
          }));
        } else {
          const ch0 = engine.getSnapshot().session.mixer.channels[0];
          engine.updateChannel(0, {
            ...ch0,
            inputSelect: 'tape',
            fader: 0.85,
            pan: 0,
            busLAssign: 'off',
            busRAssign: 'off',
            busAssignGroup: mId === 'fostex-250' ? '1-2' : ch0.busAssignGroup,
            tapeCueGain: 0.85,
          });
          engine.setMasterFader(0.85);
        }

        await engine.ensureAudioContext();
        await engine.play();
        const core = env.getWorkletCore()!;
        expect(core.isIdentitySampleRate()).toBe(true);

        const captured = new Float32Array(Math.round(sr * 0.25));
        const inZero = new Float32Array(128);
        const outL = new Float32Array(128);
        const outR = new Float32Array(128);
        let written = 0;
        while (written < captured.length) {
          const bs = Math.min(128, captured.length - written);
          core.process([inZero, inZero, inZero, inZero], outL, outR, bs);
          for (let j = 0; j < bs; j++) {
            captured[written + j] = 0.5 * (outL[j] + outR[j]);
          }
          written += bs;
        }

        const hz = estimateFreqZeroCrossing(captured, sr, Math.floor(sr * 0.05));
        expect(hz, `Machine ${mId} @ ${sr} Hz`).toBeGreaterThan(990);
        expect(hz, `Machine ${mId} @ ${sr} Hz`).toBeLessThan(1010);
        await engine.dispose();
      }
    }

    // DSP modules consistency: Filter cutoff parity, BBD delay time ms parity, Geloso / LineTransformer / NR
    const filter44 = new BiquadFilter(44100);
    const filter48 = new BiquadFilter(48000);
    filter44.setParameters('lowpass', 2000, 0.707, 0, true);
    filter48.setParameters('lowpass', 2000, 0.707, 0, true);
    const runTone = (f: BiquadFilter, sr: number, freq: number) => {
      const n = Math.round(sr * 0.2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        out[i] = f.processSample(Math.sin((2 * Math.PI * freq * i) / sr));
      }
      return computeRms(out, Math.floor(n * 0.4), n);
    };
    const mag44At2k = runTone(filter44, 44100, 2000);
    const mag48At2k = runTone(filter48, 48000, 2000);
    expect(Math.abs(mag44At2k - mag48At2k)).toBeLessThan(0.015);

    // BossDm2DelayDsp exact delay time in seconds across 44.1 vs 48 kHz
    const delayDelayMsAt = (sr: number) => {
      const dm2 = new BossDm2DelayDsp(sr);
      const n = Math.round(sr * 0.25);
      let peakIdx = -1;
      let peakVal = 0;
      const outPair = { left: 0, right: 0 };
      for (let i = 0; i < n; i++) {
        const x = i === 0 ? 1.0 : 0;
        dm2.process(x, x, 120, 0.0, outPair);
        if (i > Math.round(sr * 0.02) && Math.abs(outPair.left) > peakVal) {
          peakVal = Math.abs(outPair.left);
          peakIdx = i;
        }
      }
      return (peakIdx / sr) * 1000;
    };
    expect(Math.abs(delayDelayMsAt(44100) - 120)).toBeLessThan(2.5);
    expect(Math.abs(delayDelayMsAt(48000) - 120)).toBeLessThan(2.5);

    // Geloso Tape, Geloso Tube Amp, LineTransformer, SVF, Console3BandEq, StudioComp, PlateReverb, Dolby B/C, dbx II
    for (const sr of [44100, 48000] as const) {
      const gelosoTape = new GelosoG257TapeDsp(sr);
      const gelosoAmp = new GelosoG257TubeAmpDsp(sr);
      const trafo = new LineTransformerDsp(sr);
      const svf = new SvfFilterDsp(sr);
      const eq = new Console3BandEqDsp(sr);
      const comp = new StudioCompressorDsp(sr);
      const dbxEnc = new DbxTypeIIEncoder(sr);
      const dbxDec = new DbxTypeIIDecoder(sr);
      const dolbyBEnc = new DolbyBEncoder(sr);
      const dolbyBDec = new DolbyBDecoder(sr);
      const dolbyCEnc = new DolbyCEncoder(sr);
      const dolbyCDec = new DolbyCDecoder(sr);
      const pair = { left: 0, right: 0 };
      const dryPair = { left: 0, right: 0 };
      eq.configure({ lowFreqHz: 100, lowGainDb: 2, midFreqHz: 1000, midGainDb: 0, midQ: 1, highFreqHz: 8000, highGainDb: 2 }, true);

      const compParams = {
        thresholdDb: -14,
        ratio: 4,
        kneeDb: 4,
        attackMs: 8,
        releaseMs: 120,
        makeupDb: 2,
        sidechainHpfHz: 40,
      };
      let rmsDbx = 0;
      let rmsDolbyB = 0;
      let rmsDolbyC = 0;
      for (let i = 0; i < 4096; i++) {
        const s = 0.08 * Math.sin((2 * Math.PI * 1000 * i) / sr);
        gelosoTape.process(s, s, dryPair, pair);
        gelosoAmp.process(s, s, dryPair, pair);
        trafo.process(s, s, dryPair, pair);
        svf.process(s, s, 0, 2000, 1.0, 1.0, pair);
        eq.process(s, s, pair);
        comp.process(s, s, compParams, pair);
        expect(Number.isFinite(pair.left)).toBe(true);

        const d1 = dbxDec.processSample(dbxEnc.processSample(s));
        const b1 = dolbyBDec.processSample(dolbyBEnc.processSample(s));
        const c1 = dolbyCDec.processSample(dolbyCEnc.processSample(s));
        if (i >= 2048) {
          rmsDbx += d1 * d1;
          rmsDolbyB += b1 * b1;
          rmsDolbyC += c1 * c1;
        }
      }
      expect(Math.sqrt(rmsDbx / 2048)).toBeGreaterThan(0.03);
      expect(Math.sqrt(rmsDolbyB / 2048)).toBeGreaterThan(0.03);
      expect(Math.sqrt(rmsDolbyC / 2048)).toBeGreaterThan(0.03);
    }
  }, 30000);

  it('6. Oversampling 2x vs 4x (aliasing/THD/CPU) y bloqueo seguro durante grabación activa', async () => {
    // A) Aliasing & CPU comparison on ReelTapeMachinesDsp (2x vs 4x) at 44.1 kHz
    const measureOs = (maxOs: 2 | 4) => {
      const reel = new ReelTapeMachinesDsp(44100, {
        ...DEFAULT_REEL_TAPE_PARAMS,
        inputGainDb: 12,
        noiseReductionDb: -80,
        wowFlutterPct: 0,
      });
      reel.setMaxOversamplingFactor(maxOs);
      const n = 32768;
      const out = new Float32Array(n);
      const dryRef = { left: 0, right: 0 };
      const wetOut = { left: 0, right: 0 };
      const driveHz = 5500;
      for (let w = 0; w < 4096; w++) {
        const s = 0.25 * Math.sin((2 * Math.PI * driveHz * w) / 44100);
        reel.process(s, s, dryRef, wetOut);
      }
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        const s = 0.25 * Math.sin((2 * Math.PI * driveHz * i) / 44100);
        reel.process(s, s, dryRef, wetOut);
        out[i] = wetOut.left;
      }
      const elapsedMs = performance.now() - t0;
      const f1 = computeDftBinMag(out, 44100, 5500, 8192, 8192);
      const f2 = computeDftBinMag(out, 44100, 11000, 8192, 8192);
      const f3 = computeDftBinMag(out, 44100, 16500, 8192, 8192);
      // 5th harmonic of 5500 Hz is 27500 Hz -> folds back to 44100 - 27500 = 16600 Hz
      const alias5th = computeDftBinMag(out, 44100, 16600, 8192, 8192);
      return {
        os: reel.getActiveOversamplingFactor(),
        elapsedMs,
        f1,
        thdPct: (Math.hypot(f2, f3) / Math.max(1e-9, f1)) * 100,
        alias5thDb: 20 * Math.log10(Math.max(1e-9, alias5th / Math.max(1e-9, f1))),
      };
    };

    const os2 = measureOs(2);
    const os4 = measureOs(4);
    console.log('[BENCHMARK Oversampling 2x vs 4x]', JSON.stringify({ os2, os4 }));

    expect(os2.os).toBe(2);
    expect(os4.os).toBe(4);
    expect(os2.elapsedMs).toBeLessThan(os4.elapsedMs * 1.1);
    expect(os4.alias5thDb).toBeLessThan(-25);

    // B) Mid-recording oversampling change deferred cleanly until STOP
    const env = createMockWebAudioEnv({ hardwareRate: 44100, allowSampleRateRequest: true });
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: env.createCtx,
      createWorkletNode: env.createWorkletNode,
    });
    await engine.createNewSession({ sampleRate: 44100 });
    await engine.ensureAudioContext();

    // Add reel-tape slot to active master routing
    const snap = engine.getSnapshot();
    const nextRouting = structuredClone(snap.session.universalRouting!);
    const satSlot = nextRouting.processorSlots.find((s) => s.id === 'slot-master-sat');
    expect(satSlot).toBeDefined();
    satSlot!.processorType = 'case-reel-tape';
    satSlot!.bypassed = false;
    satSlot!.params = { ...DEFAULT_REEL_TAPE_PARAMS };
    engine.updateUniversalRouting(nextRouting);

    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, inputSelect: 'mic-line', busLAssign: 1, recArmed: true });
    const recRes = await engine.startOrPunchInRecord();
    expect(recRes.ok).toBe(true);

    // Attempt switching balanced (32x/4x) -> low-latency (2x) during active recording
    engine.setPerformanceProfile('low-latency');
    const midLat = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
    // Active profile state stays at balanced until stop so oversampling doesn't glitch mid-take
    expect(engine.getPerformanceProfile()).toBe('balanced');
    expect(midLat.pdcLatencySamples).toBeGreaterThan(150);

    engine.stop();
    expect(engine.getPerformanceProfile()).toBe('low-latency');
    await engine.dispose();
  });

  it('7. Paridad en agudos (hasta 18 kHz) y preservación de transitorios entre 44.1 kHz y 48 kHz', () => {
    const freqs = [100, 1000, 10000, 15000, 18000];
    const gainErrorDb: Record<number, number> = {};

    for (const f of freqs) {
      const runChain = (sr: number) => {
        const eq = new Console3BandEqDsp(sr);
        eq.configure({ lowFreqHz: 90, lowGainDb: 0, midFreqHz: 1200, midGainDb: 0, midQ: 1.0, highFreqHz: 8000, highGainDb: 2.5 }, true);
        const n = Math.round(sr * 0.15);
        const out = new Float32Array(n);
        const pair = { left: 0, right: 0 };
        for (let i = 0; i < n; i++) {
          const x = 0.2 * Math.sin((2 * Math.PI * f * i) / sr);
          eq.process(x, x, pair);
          out[i] = pair.left;
        }
        return computeRms(out, Math.floor(n * 0.4), n);
      };
      const r44 = runChain(44100);
      const r48 = runChain(48000);
      const diffDb = 20 * Math.log10(Math.max(1e-9, r44) / Math.max(1e-9, r48));
      gainErrorDb[f] = diffDb;
      expect(Math.abs(diffDb)).toBeLessThan(0.75);
    }

    // Transient impulse preservation (unit pulse crest & decay time in ms)
    const runImpulse = (sr: number) => {
      const eq = new Console3BandEqDsp(sr);
      eq.configure({ lowFreqHz: 90, lowGainDb: 1.5, midFreqHz: 1500, midGainDb: 0, midQ: 1.0, highFreqHz: 8000, highGainDb: 2.0 }, true);
      const n = Math.round(sr * 0.02);
      let peak = 0;
      const pair = { left: 0, right: 0 };
      for (let i = 0; i < n; i++) {
        eq.process(i === 10 ? 0.5 : 0, i === 10 ? 0.5 : 0, pair);
        peak = Math.max(peak, Math.abs(pair.left));
      }
      return peak;
    };
    const imp44 = runImpulse(44100);
    const imp48 = runImpulse(48000);
    console.log('[BENCHMARK HF Parity & Transients]', JSON.stringify({ gainErrorDb, imp44, imp48 }));
    expect(Math.abs(imp44 - imp48)).toBeLessThan(0.05);
  });

  it('8. Grabación 24-bit, punch-in/loop y sincronía multipista sin deriva temporal entre 44.1 kHz y 48 kHz', async () => {
    for (const sr of [44100, 48000] as const) {
      const sess = createInitialSessionForMachine({
        id: `sync-${sr}`,
        cassetteId: `cas-sync-${sr}`,
        machineId: 'tascam-244',
        sampleRate: sr,
      });
      sess.mixer.channels[0] = {
        ...sess.mixer.channels[0],
        inputSelect: 'mic-line',
        busLAssign: 1,
        recArmed: true,
        fader: 0.75,
      };
      sess.mixer.channels[1] = {
        ...sess.mixer.channels[1],
        inputSelect: 'mic-line',
        busRAssign: 2,
        recArmed: true,
        fader: 0.75,
      };
      sess.mixer.dbxGlobalEnabled = false;

      const outbound: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(sr, (m) => outbound.push(m), 85.725, 'tascam-244', {
        projectSampleRate: sr,
      });
      core.handleMessage({
        type: 'initState',
        machineId: 'tascam-244',
        sampleRate: sr,
        totalLengthMeters: 85.725,
        channels: sess.mixer.channels,
        recordingMode: 'sync',
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.8,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0.5,
        availablePhysicalInputs: 2,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: sess.transport,
        universalRouting: sess.universalRouting!,
      });
      core.handleMessage({ type: 'record' });

      // Record 2.0 seconds in 128-sample blocks with phase-locked 440 Hz on Trk 1 & Trk 2
      const total = sr * 2;
      const bs = 128;
      const in0 = new Float32Array(bs);
      const in1 = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      for (let cursor = 0; cursor < total; cursor += bs) {
        const len = Math.min(bs, total - cursor);
        for (let i = 0; i < len; i++) {
          const val = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 440 * (cursor + i)) / sr);
          in0[i] = val;
          in1[i] = val;
        }
        core.process([in0, in1], outL, outR, len);
      }

      core.handleMessage({ type: 'requestTapeSync', requestId: `sync-chk-${sr}` });
      const msg = outbound.find((m) => m.type === 'tapeSync' && m.requestId === `sync-chk-${sr}`);
      expect(msg && msg.type === 'tapeSync' ? msg.binaryChunks?.length ?? 0 : 0).toBeGreaterThan(0);

      // Verify zero inter-track drift between Track 0 and Track 1 chunks
      if (msg && msg.type === 'tapeSync' && msg.binaryChunks) {
        const lastTrk0 = msg.binaryChunks.filter((c) => c.trackIndex === 0).pop()!;
        const lastTrk1 = msg.binaryChunks.filter((c) => c.trackIndex === 1).pop()!;
        expect(lastTrk0.chunkId).toBe(lastTrk1.chunkId);
        let maxDiff = 0;
        for (let i = 0; i < Math.min(lastTrk0.data.length, lastTrk1.data.length); i++) {
          maxDiff = Math.max(maxDiff, Math.abs(lastTrk0.data[i] - lastTrk1.data[i]));
        }
        expect(maxDiff).toBeLessThan(1e-4);
      }
    }
  }, 20000);

  it('9. Desglose de latencia detallado (input, output, bloque interno desacoplado, PDC, lookahead, SRC) y exportación estricta 44.1 / 48 kHz', async () => {
    // A) Latency breakdown decoupled from sampleRate across profiles
    for (const sr of [44100, 48000] as const) {
      const env = createMockWebAudioEnv({
        hardwareRate: sr,
        allowSampleRateRequest: true,
        failWorklet: true,
      });
      const engine = new AudioEngine(undefined, {
        machineId: 'tascam-244',
        createAudioContext: env.createCtx,
      });
      await engine.createNewSession({ sampleRate: sr });
      await engine.ensureAudioContext();

      // Add brickwall limiter & reel-tape on master insert slots to inspect lookahead + PDC
      const nextRouting = structuredClone(engine.getSnapshot().session.universalRouting!);
      const satSlot = nextRouting.processorSlots.find((s) => s.id === 'slot-master-sat')!;
      const limSlot = nextRouting.processorSlots.find((s) => s.id === 'slot-master-3')!;
      satSlot.processorType = 'case-reel-tape';
      satSlot.bypassed = false;
      satSlot.params = { ...DEFAULT_REEL_TAPE_PARAMS };
      limSlot.processorType = 'brickwall-limiter';
      limSlot.bypassed = false;
      limSlot.params = getDefaultParamsForProcessor('brickwall-limiter');
      engine.updateUniversalRouting(nextRouting);

      engine.setPerformanceProfile('low-latency');
      const latLow = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
      engine.setPerformanceProfile('balanced');
      const latBal = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;

      expect(latLow.bufferProfileDecoupledFromSampleRate).toBe(true);
      expect(latLow.internalBlockSize).toBe(256);
      expect(latBal.internalBlockSize).toBe(1024);
      expect(latLow.srcLatencySamples).toBe(0);
      expect(latLow.isNativeSampleRate).toBe(true);
      expect(latBal.limiterLookaheadSamples).toBe(Math.max(8, Math.round(sr * 0.002)));
      expect(latBal.pdcLatencySamples).toBeGreaterThan(100);
      expect(latBal.totalEstimatedMs).toBeCloseTo(
        latBal.inputLatencyMs +
          latBal.outputLatencyMs +
          latBal.internalBlockMs +
          latBal.pdcLatencyMs +
          latBal.limiterLookaheadMs +
          latBal.srcLatencyMs,
        5
      );
      await engine.dispose();
    }

    // B) Mixdown capture & export strictly at 44.1 / 48 kHz + TPDF dither policy + legacy >48k guard
    for (const sessionSr of [44100, 48000] as const) {
      const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
      await engine.createNewSession({ sampleRate: sessionSr });
      expect(PROJECT_PCM_BIT_DEPTH).toBe(24);
      expect(PROJECT_INTERNAL_FORMAT).toBe('float32');
      expect(PROJECT_SAMPLE_RATE).toBe(48000);
      expect(getSessionSampleRateInfo(sessionSr).sampleRate).toBe(sessionSr);

      const n = sessionSr; // 1.0 s tone
      const sine = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        sine[i] = 0.4 * Math.sin((2 * Math.PI * 1000 * i) / sessionSr);
      }
      engine.importFloat32ToTrack(0, sine, sessionSr, `Master_${sessionSr}`);
      const ch0 = engine.getSnapshot().session.mixer.channels[0];
      engine.updateChannel(0, { ...ch0, inputSelect: 'tape', fader: 0.8, busLAssign: 1 });
      engine.setMasterFader(0.8);

      const mix = engine.renderStereoMixdown(`Mix-${sessionSr}`, { includeEffectTails: false });
      const wavMeta = readWavHeaderAndLeft24(await mix.wavBlob.arrayBuffer());
      expect(wavMeta.sampleRate).toBe(sessionSr);
      expect(wavMeta.bitDepth).toBe(24);

      const masterL = mix.versionRecord!.leftChannel;
      const masterR = mix.versionRecord!.rightChannel;

      for (const exportSr of [44100, 48000] as const) {
        const cfgWav = {
          ...createDefaultMixdownExportConfig({ sampleRate: exportSr }),
          format: 'wav' as const,
          wavBitDepth: 24 as const,
          dither: true,
        };
        const resWav = await exportMixdownFromMaster(
          masterL,
          masterR,
          sessionSr,
          cfgWav,
          DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
          { mixVersionId: 'b1', filenameBase: `test-${sessionSr}-${exportSr}`, triggerDownload: false }
        );
        expect(resWav.receipt.status).toBe('ok');
        expect(resWav.receipt.sampleRate).toBe(exportSr);
        expect(resWav.receipt.ditherApplied).toBe(true);
        const decWav = readWavHeaderAndLeft24(resWav.bytes!);
        expect(decWav.sampleRate).toBe(exportSr);
        const startBin = Math.min(2048, Math.floor(decWav.left.length * 0.25));
        const winLen = Math.min(8192, Math.max(1024, decWav.left.length - startBin - 1));
        const bin1k = computeDftBinMag(decWav.left, exportSr, 1000, startBin, winLen);
        const bin600 = computeDftBinMag(decWav.left, exportSr, 600, startBin, winLen);
        expect(bin1k).toBeGreaterThan(0.02);
        expect(bin1k).toBeGreaterThan(bin600 * 10);

        const cfgFlac = {
          ...createDefaultMixdownExportConfig({ sampleRate: exportSr }),
          format: 'flac' as const,
          flacBitDepth: 16 as const,
          dither: true,
        };
        expect(shouldApplyDitherForConfig(cfgFlac)).toBe(true);
        const encFlac = await encodeMasterAudioForExport(masterL, masterR, sessionSr, cfgFlac);
        expect(readFlacSampleRate(encFlac.bytes)).toBe(exportSr);
        expect(encFlac.ditherApplied).toBe(true);

        const cfgMp3 = {
          ...createDefaultMixdownExportConfig({ sampleRate: exportSr }),
          format: 'mp3' as const,
          mp3Mode: 'cbr' as const,
          mp3BitrateKbps: 320 as const,
          dither: true,
        };
        expect(shouldApplyDitherForConfig(cfgMp3)).toBe(false);
        const encMp3 = await encodeMasterAudioForExport(masterL, masterR, sessionSr, cfgMp3);
        expect(encMp3.effectiveSampleRate).toBe(exportSr);
        expect(encMp3.ditherApplied).toBe(false);
      }

      // Guard: legacy invalid rates (e.g. 96000) normalize strictly to 48000 (44.1 / 48 policy)
      expect(resolveSessionSampleRate(96000, 48000)).toBe(48000);
      expect(resampleFloat32Sinc(masterL, 48000, 44100).length).toBeGreaterThan(0);

      await engine.dispose();
    }
  }, 20000);

  it('10. Escenarios comparativos Etapa 7 (1 pista mono, ReelTape + Geloso G-257 simultáneos, 3 inserts + AUX + Rec&Play >10 s y sesiones heredadas 48k vs nuevas 44.1k)', () => {
    ensureBuiltinUniversalProcessorsRegistered();
    const blockSize = 128;

    const runScenario = (opts: { sampleRate: SessionSampleRate; mode: 'mono' | 'full-chain'; durationSec: number }) => {
      const { sampleRate, mode, durationSec } = opts;
      const sess = createInitialSessionForMachine({
        id: `etapa7-${mode}-${sampleRate}`,
        cassetteId: `cas-etapa7-${mode}-${sampleRate}`,
        machineId: 'tascam-246',
        sampleRate,
      });
      const hw = resolveMachineHardwareConfig('tascam-246').hardwareConfig;
      const routing = createDefaultUniversalRoutingConfig(hw.capabilities);

      if (mode === 'full-chain') {
        const ch1In = routing.processorSlots.find((s) => s.id === 'slot-ch1-in');
        if (ch1In) {
          ch1In.processorType = 'geloso-g257-tube-amp';
          ch1In.bypassed = false;
          ch1In.params = getDefaultParamsForProcessor('geloso-g257-tube-amp');
        }
        const ch2Post = routing.processorSlots.find((s) => s.id === 'slot-ch2-posteq-1');
        if (ch2Post) {
          ch2Post.processorType = 'geloso-g257-tape';
          ch2Post.bypassed = false;
          ch2Post.params = getDefaultParamsForProcessor('geloso-g257-tape');
        }
        const masterSat = routing.processorSlots.find((s) => s.id === 'slot-master-sat');
        if (masterSat) {
          masterSat.processorType = 'case-reel-tape';
          masterSat.bypassed = false;
          masterSat.params = { ...DEFAULT_REEL_TAPE_PARAMS };
        }
        const fx1 = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb');
        if (fx1) {
          fx1.processorType = 'yamaha-spx90';
          fx1.bypassed = false;
          fx1.params = getDefaultParamsForProcessor('yamaha-spx90');
        }
        routing.connections = routing.connections.map((c) =>
          c.id === 'conn-send-machine-aux-fx1' ? { ...c, enabled: true, params: { ...c.params, gain: 0.55 } } : c
        );
        routing.returns = routing.returns.map((r) =>
          r.id === 'return-1' ? { ...r, mute: false, volume: 0.65 } : r
        );
      }

      // Track 0..2 playback, Track 3 armed for simultaneous Rec & Play in full-chain mode
      sess.mixer.channels.forEach((ch, idx) => {
        if (mode === 'mono') {
          ch.inputSelect = idx === 0 ? 'tape' : 'off';
          ch.fader = idx === 0 ? 0.8 : 0;
          ch.pgmAssign = idx === 0 ? [true, false, false, false] : [false, false, false, false];
        } else if (idx < 3) {
          ch.inputSelect = 'tape';
          ch.fader = 0.75;
          ch.auxGain = 0.4;
          ch.auxMode = 'post';
        } else if (idx === 3) {
          ch.inputSelect = 'mic-line';
          ch.fader = 0.75;
          ch.recArmed = true;
          ch.pgmAssign = [false, false, false, true];
        }
      });

      const core = new WorkletProcessorCore(
        sampleRate,
        () => {},
        85.725,
        'tascam-246',
        { projectSampleRate: sampleRate, performanceInstrumentationEnabled: true }
      );
      const totalSamples = durationSec * sampleRate;
      const preload = new Float32Array(Math.min(sampleRate * 2, totalSamples));
      for (let i = 0; i < preload.length; i++) {
        preload[i] = 0.14 * Math.sin((2 * Math.PI * 330 * i) / sampleRate);
      }
      const chunks = [
        { trackIndex: 0 as const, chunkId: 0, sampleRate, bitDepth: 24 as const, pcmEncoding: 'float32' as const, data: preload },
        ...(mode === 'full-chain'
          ? [
              { trackIndex: 1 as const, chunkId: 0, sampleRate, bitDepth: 24 as const, pcmEncoding: 'float32' as const, data: preload },
              { trackIndex: 2 as const, chunkId: 0, sampleRate, bitDepth: 24 as const, pcmEncoding: 'float32' as const, data: preload },
            ]
          : []),
      ];

      core.handleMessage({
        type: 'initState',
        machineId: 'tascam-246',
        sampleRate,
        totalLengthMeters: 85.725,
        channels: sess.mixer.channels,
        recordingMode: mode === 'full-chain' ? 'sync' : 'sync',
        monitoringMode: 'remix',
        dbxEnabled: true,
        masterFader: 0.82,
        auxReturnGain: 0.5,
        auxLoopback: false,
        phonesLevel: 0.4,
        availablePhysicalInputs: 2,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: sess.transport,
        universalRouting: routing,
        automation: {
          version: 1,
          enabled: mode === 'full-chain',
          globalMode: 'read',
          lanes:
            mode === 'full-chain'
              ? [0, 1, 2, 3, 4, 5].map((idx) => ({
                  id: `l-${idx}`,
                  target: `ch:${idx + 1}:fader` as const,
                  label: `CH ${idx + 1} Fader`,
                  min: 0,
                  max: 1,
                  defaultValue: 0.75,
                  unit: '',
                  mode: 'read' as const,
                  points: [
                    { id: `p0-${idx}`, positionMeters: 0, value: 0.72 },
                    { id: `p1-${idx}`, positionMeters: 0.8, value: 0.84 },
                  ],
                }))
              : [],
        },
        binaryChunks: chunks.map((c) => ({
          trackIndex: c.trackIndex,
          chunkId: c.chunkId,
          data: new Float32Array(c.data),
        })),
      });
      core.handleMessage({ type: mode === 'full-chain' ? 'record' : 'play' });

      const inBus = [
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
      ];
      for (let i = 0; i < blockSize; i++) {
        inBus[3][i] = 0.08 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
      }
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);

      // Warmup
      for (let w = 0; w < 128; w++) {
        core.process(inBus, outL, outR, blockSize);
      }
      core.handleMessage({ type: 'resetPerformanceStats' });

      const blocks = Math.floor(totalSamples / blockSize);
      const heapBefore = process.memoryUsage().heapUsed;
      let glitches = 0;
      for (let b = 0; b < blocks; b++) {
        core.process(inBus, outL, outR, blockSize);
        for (let i = 0; i < blockSize; i++) {
          if (!Number.isFinite(outL[i]) || !Number.isFinite(outR[i]) || Math.abs(outL[i]) > 16 || Math.abs(outR[i]) > 16) {
            glitches++;
          }
        }
      }
      const heapAfter = process.memoryUsage().heapUsed;
      const stats = core.getPerformanceStatsSnapshot();
      const srcStats = core.getSrcConversionStats();

      return {
        mode,
        sampleRate,
        effectiveSampleRate: core.deviceSampleRate,
        isIdentitySampleRate: core.isIdentitySampleRate(),
        blocks: stats.blockCount,
        budgetMs: Number(stats.budgetMs.toFixed(4)),
        avgBlockMs: Number(stats.avgBlockMs.toFixed(4)),
        p95BlockMs: Number(stats.p95BlockMs.toFixed(4)),
        maxBlockMs: Number(stats.maxBlockMs.toFixed(4)),
        cpuLoadPercent: Number(stats.cpuLoadPercent.toFixed(2)),
        peakCpuLoadPercent: Number(stats.peakCpuLoadPercent.toFixed(2)),
        overrunCount: stats.overrunCount,
        glitches,
        heapDeltaKb: Number(((heapAfter - heapBefore) / 1024).toFixed(1)),
        inputSrcConversions: srcStats.inputSrcConversions,
        outputSrcConversions: srcStats.outputSrcConversions,
      };
    };

    const mono44 = runScenario({ sampleRate: 44100, mode: 'mono', durationSec: 11 });
    const mono48 = runScenario({ sampleRate: 48000, mode: 'mono', durationSec: 11 });
    const full44 = runScenario({ sampleRate: 44100, mode: 'full-chain', durationSec: 11 });
    const full48 = runScenario({ sampleRate: 48000, mode: 'full-chain', durationSec: 11 });

    console.log(
      '[BENCHMARK Etapa7 Mono & FullChain ReelTape+Geloso+RecPlay 11s]',
      JSON.stringify({ mono44, mono48, full44, full48 })
    );

    expect(mono44.glitches).toBe(0);
    expect(mono48.glitches).toBe(0);
    expect(full44.glitches).toBe(0);
    expect(full48.glitches).toBe(0);
    expect(mono44.inputSrcConversions).toBe(0);
    expect(mono44.outputSrcConversions).toBe(0);
    expect(full44.inputSrcConversions).toBe(0);
    expect(full44.outputSrcConversions).toBe(0);
    expect(full48.inputSrcConversions).toBe(0);
    expect(full48.outputSrcConversions).toBe(0);
    expect(full44.effectiveSampleRate).toBe(44100);
    expect(full48.effectiveSampleRate).toBe(48000);
    expect(full44.avgBlockMs).toBeLessThan(full44.budgetMs);
    expect(full48.avgBlockMs).toBeLessThan(full48.budgetMs);

    // Legacy 48 kHz session compatibility (missing sampleRate field preserves 48000 without silent mutation)
    const rawLegacy = createInitialSessionForMachine({
      id: 'legacy-no-sr',
      cassetteId: 'cas-legacy',
      machineId: 'tascam-244',
    });
    const withoutSampleRate = { ...rawLegacy } as Record<string, unknown>;
    delete withoutSampleRate.sampleRate;
    const loadedLegacy = normalizeLoadedSession(withoutSampleRate as unknown as typeof rawLegacy);
    expect(loadedLegacy.sampleRate).toBe(48000);

    // New 44.1 kHz session preserves 44100 across normalization
    const new44 = createInitialSessionForMachine({
      id: 'new-441',
      cassetteId: 'cas-441',
      machineId: 'teac-144',
      sampleRate: 44100,
    });
    expect(normalizeLoadedSession(new44).sampleRate).toBe(44100);
  }, 45000);
});
