import { describe, expect, it, vi } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { BiquadFilter } from '../../dsp/filters/BiquadFilter';
import { blendLinearBuffers, LinearBiquadChain } from '../../dsp/filters/LinearVectorChain';
import { LineTransformerDsp } from '../../dsp/effects/LineTransformerProcessor';
import { ReelTapeMachinesDsp } from '../../dsp/effects/ReelTapeMachinesProcessor';
import { Console3BandEqDsp } from '../../dsp/effects/SaturationFilterModProcessors';
import {
  ensureBuiltinUniversalProcessorsRegistered,
  getDefaultParamsForProcessor,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { PermalloyHeadStage } from '../../dsp/heads/HeadStage';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  DEFAULT_PERFORMANCE_PROFILE,
  resolvePerformanceProfile,
} from '../../engine/PerformanceProfile';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { FOSTEX_250_HARDWARE_CONFIG } from '../../machines/fostex250/Fostex250Config';
import {
  TASCAM_244_CAPABILITIES,
  TASCAM_244_HARDWARE_CONFIG,
} from '../../machines/tascam244/Tascam244Config';
import {
  createDefaultUniversalRoutingConfig,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';

function createTestSignal(length: number, freq1 = 440, freq2 = 2900): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] =
      0.35 * Math.sin((2 * Math.PI * freq1 * i) / 48000) +
      0.18 * Math.cos((2 * Math.PI * freq2 * i) / 48000);
  }
  return out;
}

describe('Fase 4 — Arquitectura, Vectorización Selectiva, Perfiles e Instrumentación', () => {
  describe('1. Vectorización selectiva de cadenas lineales', () => {
    it('BiquadFilter: processBlockInPlace y processBlock igualan el camino escalar (estable y en smoothing)', () => {
      const len = 128;
      const src = createTestSignal(len);

      const scalarSettled = new BiquadFilter(48000);
      const vecInPlaceSettled = new BiquadFilter(48000);
      const vecOutSettled = new BiquadFilter(48000);

      scalarSettled.setParameters('peaking', 1200, 1.4, 4.5, true);
      vecInPlaceSettled.setParameters('peaking', 1200, 1.4, 4.5, true);
      vecOutSettled.setParameters('peaking', 1200, 1.4, 4.5, true);

      expect(vecInPlaceSettled.isSettled()).toBe(true);

      const expected = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        expected[i] = scalarSettled.processSample(src[i]);
      }

      const inPlaceBuf = new Float32Array(src);
      vecInPlaceSettled.processBlockInPlace(inPlaceBuf, len, 0);

      const outBuf = new Float32Array(len);
      vecOutSettled.processBlock(src, outBuf, len, 0, 0);

      for (let i = 0; i < len; i++) {
        expect(Math.abs(inPlaceBuf[i] - expected[i])).toBeLessThan(1e-7);
        expect(Math.abs(outBuf[i] - expected[i])).toBeLessThan(1e-7);
      }

      // Smoothing (unsettled coefficients) with non-zero offset
      const scalarSmooth = new BiquadFilter(48000);
      const vecSmooth = new BiquadFilter(48000);
      scalarSmooth.setParameters('lowshelf', 220, 0.707, 0, true);
      vecSmooth.setParameters('lowshelf', 220, 0.707, 0, true);
      scalarSmooth.setParameters('lowshelf', 220, 0.707, 6.0, false);
      vecSmooth.setParameters('lowshelf', 220, 0.707, 6.0, false);
      expect(vecSmooth.isSettled()).toBe(false);

      const sliceOffset = 16;
      const sliceCount = 64;
      const smoothBuf = new Float32Array(src);
      for (let i = sliceOffset; i < sliceOffset + sliceCount; i++) {
        expected[i] = scalarSmooth.processSample(src[i]);
      }
      vecSmooth.processBlockInPlace(smoothBuf, sliceCount, sliceOffset);
      for (let i = sliceOffset; i < sliceOffset + sliceCount; i++) {
        expect(Math.abs(smoothBuf[i] - expected[i])).toBeLessThan(1e-7);
      }
    });

    it('LinearBiquadChain, PermalloyHeadStage y Console3BandEqDsp vectorizan bloques con equivalencia numérica', () => {
      const len = 128;
      const sigL = createTestSignal(len, 330, 4100);
      const sigR = createTestSignal(len, 520, 2300);

      // LinearBiquadChain + blendLinearBuffers
      const s1A = new BiquadFilter(48000);
      const s2A = new BiquadFilter(48000);
      const s1B = new BiquadFilter(48000);
      const s2B = new BiquadFilter(48000);
      s1A.setParameters('highpass', 90, 0.707, 0, true);
      s2A.setParameters('highshelf', 6500, 0.707, 3.2, true);
      s1B.setParameters('highpass', 90, 0.707, 0, true);
      s2B.setParameters('highshelf', 6500, 0.707, 3.2, true);

      const chain = new LinearBiquadChain([s1A, s2A], 0.85);
      const vecWet = new Float64Array(len);
      chain.processInto(sigL, vecWet, len);
      const blended = new Float64Array(len);
      blendLinearBuffers(sigL, vecWet, blended, len, 0.3, 0.7);

      for (let i = 0; i < len; i++) {
        const refWet = s2B.processSample(s1B.processSample(sigL[i])) * 0.85;
        const refBlend = sigL[i] * 0.3 + refWet * 0.7;
        expect(Math.abs(blended[i] - refBlend)).toBeLessThan(1e-12);
      }

      // PermalloyHeadStage.processPlaybackBlock
      const headScalar = new PermalloyHeadStage(48000);
      const headVec = new PermalloyHeadStage(48000);
      const headBuf = new Float64Array(sigL);
      headVec.processPlaybackBlock(headBuf, len);
      for (let i = 0; i < len; i++) {
        expect(Math.abs(headBuf[i] - headScalar.processPlaybackSample(sigL[i]))).toBeLessThan(1e-12);
      }

      // Console3BandEqDsp stereo + mono block
      const eqScalar = new Console3BandEqDsp(48000);
      const eqVec = new Console3BandEqDsp(48000);
      const eqParams = {
        lowFreqHz: 110,
        lowGainDb: 3.5,
        midFreqHz: 1450,
        midGainDb: -2.4,
        midQ: 0.9,
        highFreqHz: 9000,
        highGainDb: 2.8,
      };
      eqScalar.configure(eqParams, true);
      eqVec.configure(eqParams, true);

      const bufL = new Float64Array(sigL);
      const bufR = new Float64Array(sigR);
      eqVec.processStereoBlock(bufL, bufR, len);
      const pair = { left: 0, right: 0 };
      for (let i = 0; i < len; i++) {
        eqScalar.process(sigL[i], sigR[i], pair);
        expect(Math.abs(bufL[i] - pair.left)).toBeLessThan(1e-12);
        expect(Math.abs(bufR[i] - pair.right)).toBeLessThan(1e-12);
      }

      const eqMonoScalar = new Console3BandEqDsp(48000);
      const eqMonoVec = new Console3BandEqDsp(48000);
      eqMonoScalar.configure(eqParams, true);
      eqMonoVec.configure(eqParams, true);
      const monoBuf = new Float64Array(sigL);
      eqMonoVec.processMonoBlock(monoBuf, len);
      for (let i = 0; i < len; i++) {
        eqMonoScalar.process(sigL[i], sigL[i], pair);
        expect(Math.abs(monoBuf[i] - pair.left)).toBeLessThan(1e-12);
      }
    });

    it('UniversalRoutingEngine clasifica cadenas puramente lineales vs no lineales y vectoriza bloques puntuales y de máster', () => {
      ensureBuiltinUniversalProcessorsRegistered();

      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      cfg.processorSlots.push(
        {
          id: 'slot-hpf',
          processorType: 'hpf-80hz',
          label: 'HPF',
          bypassed: false,
          params: { ...getDefaultParamsForProcessor('hpf-80hz'), cutoffHz: 110, mix: 0.85 },
        },
        {
          id: 'slot-eq',
          processorType: 'parametric-bus-eq',
          label: 'Para EQ',
          bypassed: false,
          params: {
            ...getDefaultParamsForProcessor('parametric-bus-eq'),
            lowDb: 2.5,
            midDb: -1.8,
            highDb: 3.1,
            mix: 0.9,
          },
        },
        {
          id: 'slot-master-tilt',
          processorType: 'warm-tilt',
          label: 'Warm Tilt',
          bypassed: false,
          params: { ...getDefaultParamsForProcessor('warm-tilt'), tiltDb: 2.2, mix: 0.8 },
        },
        {
          id: 'slot-nl',
          processorType: 'tube-overdrive',
          label: 'Tube Drive',
          bypassed: false,
          params: getDefaultParamsForProcessor('tube-overdrive'),
        }
      );
      cfg.connections.push(
        {
          id: 'conn-ch1-linear',
          type: 'insert',
          sourceNodeId: 'ch-1:post-eq',
          destinationNodeId: 'ch-1:post-eq',
          signalType: 'insert-chain',
          channelFormat: 'mono',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
          processorSlotIds: ['slot-hpf', 'slot-eq'],
        },
        {
          id: 'conn-ch2-nonlinear',
          type: 'insert',
          sourceNodeId: 'ch-2:post-eq',
          destinationNodeId: 'ch-2:post-eq',
          signalType: 'insert-chain',
          channelFormat: 'mono',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
          processorSlotIds: ['slot-hpf', 'slot-nl'],
        },
        {
          id: 'conn-master-linear',
          type: 'insert',
          sourceNodeId: 'master:master-bus',
          destinationNodeId: 'master:master-bus',
          signalType: 'insert-chain',
          channelFormat: 'stereo',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
          processorSlotIds: ['slot-master-tilt'],
        }
      );

      const engineA = new UniversalRoutingEngine(48000, TASCAM_244_CAPABILITIES, cfg);
      const engineB = new UniversalRoutingEngine(48000, TASCAM_244_CAPABILITIES, cfg);

      expect(engineA.isPointLinearVectorizable('ch-1:post-eq')).toBe(true);
      expect(engineA.isPointLinearVectorizable('ch-2:post-eq')).toBe(false);
      expect(engineA.isMasterChainLinearVectorizable()).toBe(true);
      expect(engineA.getVectorizedLinearChainCount()).toBeGreaterThanOrEqual(2);

      // Verify UniversalDspProcessorInstance.isLinearChain classification directly
      const linearInst = new UniversalDspProcessorInstance(48000, 'parametric-bus-eq');
      const nonlinearInst = new UniversalDspProcessorInstance(48000, 'line-transformer');
      expect(linearInst.isLinearChain()).toBe(true);
      expect(nonlinearInst.isLinearChain()).toBe(false);

      // Mono insert block vs scalar equivalence
      const len = 128;
      const monoSig = createTestSignal(len, 240, 3200);
      const monoVec = new Float64Array(monoSig);
      expect(engineA.processPointMonoBlock('ch-1:post-eq', monoVec, len)).toBe(true);
      for (let i = 0; i < len; i++) {
        const ref = engineB.processChannelPostEq(0, monoSig[i]);
        expect(Math.abs(monoVec[i] - ref)).toBeLessThan(1e-12);
      }

      // Master chain block vs scalar equivalence
      const sigL = createTestSignal(len, 180, 5200);
      const sigR = createTestSignal(len, 410, 1900);
      const masterL = new Float64Array(sigL);
      const masterR = new Float64Array(sigR);
      engineA.processMasterChainBlock(masterL, masterR, len);
      const pair = { left: 0, right: 0 };
      for (let i = 0; i < len; i++) {
        engineB.processMasterChainSample(sigL[i], sigR[i], pair);
        expect(Math.abs(masterL[i] - pair.left)).toBeLessThan(1e-12);
        expect(Math.abs(masterR[i] - pair.right)).toBeLessThan(1e-12);
      }
    });
  });

  describe('2. Perfiles LOW LATENCY, BALANCED y HIGH QUALITY', () => {
    it('resuelve parámetros canónicos y AudioEngine aplica latencyHint y fallbackBufferSize según perfil', async () => {
      const low = resolvePerformanceProfile('low-latency');
      const bal = resolvePerformanceProfile(DEFAULT_PERFORMANCE_PROFILE);
      const hi = resolvePerformanceProfile('high-quality');

      expect(low.audioContextLatencyHint).toBe('interactive');
      expect(low.fallbackBufferSize).toBe(256);
      expect(low.maxOversamplingFactor).toBe(2);
      expect(low.tapeInterpolationMode).toBe('linear');

      expect(bal.audioContextLatencyHint).toBe('balanced');
      expect(bal.fallbackBufferSize).toBe(1024);
      expect(bal.maxOversamplingFactor).toBe(32);
      expect(bal.tapeInterpolationMode).toBe('machine-default');

      expect(hi.audioContextLatencyHint).toBe('playback');
      expect(hi.fallbackBufferSize).toBe(2048);
      expect(hi.maxOversamplingFactor).toBe(32);
      expect(hi.tapeInterpolationMode).toBe('cubic');

      const seenContextOptions: AudioContextOptions[] = [];
      const seenBufferSizes: number[] = [];

      const createMockCtx = (opts?: AudioContextOptions) => {
        if (opts) seenContextOptions.push(opts);
        return {
          sampleRate: 48000,
          state: 'running',
          destination: {},
          resume: async () => undefined,
          close: async () => undefined,
          createChannelMerger: () => ({ connect: () => undefined, disconnect: () => undefined }),
          createGain: () => ({
            gain: { value: 0 },
            connect: () => undefined,
            disconnect: () => undefined,
          }),
          createAnalyser: () => ({
            fftSize: 256,
            smoothingTimeConstant: 0,
            connect: () => undefined,
            disconnect: () => undefined,
            getFloatTimeDomainData: (arr: Float32Array) => arr.fill(0),
          }),
          createScriptProcessor: (bufSize: number) => {
            seenBufferSizes.push(bufSize);
            return {
              onaudioprocess: null,
              connect: () => undefined,
              disconnect: () => undefined,
            };
          },
        } as unknown as AudioContext;
      };

      const engine = new AudioEngine(undefined, {
        performanceProfile: 'low-latency',
        createAudioContext: createMockCtx,
      });

      await engine.ensureAudioContext();
      expect(seenContextOptions[0]?.latencyHint).toBe('interactive');
      expect(seenBufferSizes[0]).toBe(256);

      engine.setPerformanceProfile('high-quality');
      expect(engine.getPerformanceProfile()).toBe('high-quality');
      expect(seenBufferSizes[1]).toBe(2048);
      engine.dispose();
    });

    it('acota oversampling de LineTransformer y ReelTapeMachines según techo del perfil y actualiza latencia PDC', () => {
      const tx = new LineTransformerDsp(48000);
      tx.configure(
        {
          voicing: 0,
          crushDb: 6,
          crushX2: 0,
          boost: 0,
          strength: 5,
          morph: 0,
          dna: 0,
          oversampling: 4, // 16x
          dcFilter: 1,
          outGainDb: 0,
        },
        true
      );
      expect(tx.getEffectiveOversamplingFactor()).toBe(16);

      tx.setMaxOversamplingFactor(2);
      expect(tx.getEffectiveOversamplingFactor()).toBe(2);

      tx.setMaxOversamplingFactor(32);
      expect(tx.getEffectiveOversamplingFactor()).toBe(16);

      const reel = new ReelTapeMachinesDsp(48000);
      expect(reel.getActiveOversamplingFactor()).toBe(4);
      const lat4x = reel.getLatencySamples();
      expect(lat4x).toBe(177);

      reel.setMaxOversamplingFactor(2);
      expect(reel.getActiveOversamplingFactor()).toBe(2);
      expect(reel.getLatencySamples()).toBe(169);

      reel.setMaxOversamplingFactor(32);
      expect(reel.getActiveOversamplingFactor()).toBe(4);
      expect(reel.getLatencySamples()).toBe(177);

      // Integration through UniversalRoutingEngine
      ensureBuiltinUniversalProcessorsRegistered();
      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      cfg.processorSlots.push({
        id: 'slot-reel',
        processorType: 'case-reel-tape',
        label: 'Reel Tape',
        bypassed: false,
        params: getDefaultParamsForProcessor('case-reel-tape'),
      });
      cfg.connections.push({
        id: 'conn-ch1-reel',
        type: 'insert',
        sourceNodeId: 'ch-1:post-eq',
        destinationNodeId: 'ch-1:post-eq',
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
        processorSlotIds: ['slot-reel'],
      });

      const routing = new UniversalRoutingEngine(48000, TASCAM_244_CAPABILITIES, cfg);
      expect(routing.getMaxParallelLatencySamples()).toBe(177);
      routing.setOversamplingCeiling(2);
      expect(routing.getMaxParallelLatencySamples()).toBe(169);
      routing.setOversamplingCeiling(32);
      expect(routing.getMaxParallelLatencySamples()).toBe(177);
    });

    it('conmuta interpolación lineal vs cúbica en TapeCoreKernel y frecuencia de telemetría en WorkletProcessorCore', () => {
      const tape244 = new SparseTapeMedium(
        85.725,
        TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        48000
      );
      const tr244 = new TransportEngine(
        85.725,
        TASCAM_244_HARDWARE_CONFIG.transport,
        TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec
      );
      const kernel244 = new Tascam244DspKernel(48000, tape244, tr244, TASCAM_244_HARDWARE_CONFIG);
      expect(kernel244.isCubicTapeInterpolationActive()).toBe(false);
      kernel244.setPerformanceProfile('high-quality');
      expect(kernel244.isCubicTapeInterpolationActive()).toBe(true);
      kernel244.setPerformanceProfile('low-latency');
      expect(kernel244.isCubicTapeInterpolationActive()).toBe(false);

      const tape250 = new SparseTapeMedium(
        85.725,
        FOSTEX_250_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
        48000
      );
      const tr250 = new TransportEngine(
        85.725,
        FOSTEX_250_HARDWARE_CONFIG.transport,
        FOSTEX_250_HARDWARE_CONFIG.cassette.defaultFormatSpec
      );
      const kernel250 = new Tascam244DspKernel(48000, tape250, tr250, FOSTEX_250_HARDWARE_CONFIG);
      expect(kernel250.isCubicTapeInterpolationActive()).toBe(true);
      kernel250.setPerformanceProfile('low-latency');
      expect(kernel250.isCubicTapeInterpolationActive()).toBe(false);

      // WorkletProcessorCore telemetry rate per profile
      const outbound: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(48000, (m) => outbound.push(m), undefined, undefined, {
        performanceProfile: 'low-latency',
      });
      core.handleMessage({ type: 'play' });

      const inBus = [new Float32Array(128), new Float32Array(128)];
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);

      // 45 Hz @ 48000 Hz => floor(48000/45) = 1066 samples => 9 blocks = 1152 samples triggers telemetry
      for (let b = 0; b < 9; b++) {
        core.process(inBus, outL, outR, 128);
      }
      const lowTelemetryCount = outbound.filter((m) => m.type === 'telemetry').length;
      expect(lowTelemetryCount).toBe(1);

      outbound.length = 0;
      core.handleMessage({ type: 'setPerformanceProfile', profile: 'high-quality' });
      // 20 Hz @ 48000 Hz => 2400 samples => 9 blocks = 1152 samples should NOT trigger yet; 19 blocks = 2432 triggers
      for (let b = 0; b < 9; b++) {
        core.process(inBus, outL, outR, 128);
      }
      expect(outbound.filter((m) => m.type === 'telemetry').length).toBe(0);
      for (let b = 0; b < 10; b++) {
        core.process(inBus, outL, outR, 128);
      }
      const hiMsgs = outbound.filter(
        (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry'
      );
      expect(hiMsgs.length).toBe(1);
      expect(hiMsgs[0].performanceProfile).toBe('high-quality');

      // Profile persists across setMachine
      core.handleMessage({ type: 'setMachine', machineId: 'teac-144' });
      outbound.length = 0;
      for (let b = 0; b < 19; b++) {
        core.process(inBus, outL, outR, 128);
      }
      const postMachineMsgs = outbound.filter(
        (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry'
      );
      expect(postMachineMsgs[0]?.performanceProfile).toBe('high-quality');
    });
  });

  describe('3. Instrumentación permanente opcional de rendimiento (0% overhead si está apagada)', () => {
    it('omite llamadas a performance.now() y perfStats cuando está desactivada, y reporta métricas exactas al activarse', () => {
      let fakeClockMs = 100;
      const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeClockMs);

      try {
        const outbound: WorkletOutboundMessage[] = [];
        const core = new WorkletProcessorCore(48000, (m) => outbound.push(m), undefined, undefined, {
          performanceProfile: 'balanced',
          performanceInstrumentationEnabled: false,
        });
        core.handleMessage({ type: 'play' });

        const inBus = [new Float32Array(128), new Float32Array(128)];
        const outL = new Float32Array(128);
        const outR = new Float32Array(128);

        // 13 blocks (13 * 128 = 1664 >= 1600 interval) with instrumentation OFF -> 0 calls to performance.now()
        for (let b = 0; b < 13; b++) {
          core.process(inBus, outL, outR, 128);
        }
        expect(nowSpy).not.toHaveBeenCalled();
        const offTelemetry = outbound.filter(
          (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry'
        );
        expect(offTelemetry.length).toBe(1);
        expect(offTelemetry[0].perfStats).toBeUndefined();

        // Enable instrumentation dynamically (telemetry counter just reset to 0!)
        outbound.length = 0;
        core.handleMessage({ type: 'setPerformanceInstrumentation', enabled: true });

        // Simulate deterministic 0.8 ms per block (< budget 2.6667 ms) and 1 overrun block of 4.0 ms
        let blockIdx = 0;
        nowSpy.mockImplementation(() => {
          const isEnd = nowSpy.mock.calls.length % 2 === 0;
          if (!isEnd) return fakeClockMs;
          const delta = blockIdx === 5 ? 4.0 : 0.8;
          blockIdx += 1;
          fakeClockMs += delta;
          return fakeClockMs;
        });

        for (let b = 0; b < 13; b++) {
          core.process(inBus, outL, outR, 128);
        }

        expect(nowSpy).toHaveBeenCalledTimes(26); // 2 calls (start + end) per block for 13 blocks
        const onTelemetry = outbound.filter(
          (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry'
        );
        expect(onTelemetry.length).toBe(1);
        const stats = onTelemetry[onTelemetry.length - 1].perfStats;
        expect(stats).toBeDefined();
        expect(stats!.enabled).toBe(true);
        expect(stats!.blockCount).toBe(13);
        expect(stats!.totalProcessedSamples).toBe(13 * 128);
        expect(stats!.overrunCount).toBe(1);
        expect(stats!.maxBlockMs).toBeCloseTo(4.0, 5);
        expect(stats!.avgBlockMs).toBeCloseTo((12 * 0.8 + 4.0) / 13, 4);
        expect(stats!.budgetMs).toBeCloseTo((128 / 48000) * 1000, 4);
        expect(stats!.cpuLoadPercent).toBeGreaterThan(0);

        // Reset counters
        core.handleMessage({ type: 'resetPerformanceStats' });
        outbound.length = 0;
        nowSpy.mockClear();
        for (let b = 0; b < 13; b++) {
          core.process(inBus, outL, outR, 128);
        }
        const postResetStats = outbound
          .filter(
            (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> =>
              m.type === 'telemetry'
          )
          .pop()?.perfStats;
        expect(postResetStats?.blockCount).toBe(13);

        // Disable instrumentation again -> stops calling performance.now() and removes perfStats
        core.handleMessage({ type: 'setPerformanceInstrumentation', enabled: false });
        outbound.length = 0;
        nowSpy.mockClear();
        for (let b = 0; b < 16; b++) {
          core.process(inBus, outL, outR, 128);
        }
        expect(nowSpy).not.toHaveBeenCalled();
        const postOff = outbound.filter(
          (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry'
        );
        expect(postOff.length).toBeGreaterThanOrEqual(1);
        expect(postOff[0].perfStats).toBeUndefined();
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('AudioEngine expone toggle de instrumentación, métricas en diagnóstico cuando está activa y null cuando está apagada', () => {
      const engine = new AudioEngine();
      expect(engine.isPerformanceInstrumentationEnabled()).toBe(false);
      expect(engine.getPerformanceStats()).toBeNull();
      expect(engine.getSnapshot().performanceStats).toBeNull();
      expect(engine.getConnectionDiagnostics().audioEngine.performanceStats).toBeNull();

      engine.setPerformanceInstrumentationEnabled(true);
      expect(engine.isPerformanceInstrumentationEnabled()).toBe(true);
      const stats = engine.getPerformanceStats();
      expect(stats).not.toBeNull();
      expect(stats!.enabled).toBe(true);
      expect(stats!.activeProfile).toBe('balanced');

      engine.setPerformanceProfile('low-latency');
      expect(engine.getConnectionDiagnostics().audioEngine.performanceProfile).toBe('low-latency');

      engine.setPerformanceInstrumentationEnabled(false);
      expect(engine.getPerformanceStats()).toBeNull();
      engine.dispose();
    });
  });
});
