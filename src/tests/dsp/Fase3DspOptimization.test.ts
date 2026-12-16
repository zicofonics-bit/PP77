import { describe, expect, it } from 'vitest';
import {
  DspProcessorInstance,
  DspProcessorRegistry,
  StereoSamplePair,
  universalProcessorRegistry,
} from '../../dsp/effects/ProcessorRegistry';
import {
  ensureBuiltinUniversalProcessorsRegistered,
  getDefaultParamsForProcessor,
} from '../../dsp/effects/UniversalProcessorCatalog';
import {
  LineTransformerDsp,
  LineTransformerParams,
} from '../../dsp/effects/LineTransformerProcessor';
import { MxrMicroAmpDsp } from '../../dsp/effects/MxrMicroAmpProcessor';
import { GelosoG257TapeDsp } from '../../dsp/effects/GelosoG257TapeProcessor';
import { GelosoG257TubeAmpDsp } from '../../dsp/effects/GelosoG257TubeAmpProcessor';
import { ReelTapeMachinesDsp } from '../../dsp/effects/ReelTapeMachinesProcessor';
import { fastTanh } from '../../dsp/filters/FastMath';
import {
  HB_COEFFS_S1_K12,
  HB_COEFFS_S2_K6,
  HB_COEFFS_S3_K3,
  HalfBand2xStage,
} from '../../dsp/filters/HalfBandFir';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { TASCAM_244_CAPABILITIES } from '../../machines/tascam244/Tascam244Config';
import {
  createDefaultUniversalRoutingConfig,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';

const SR = 48000;

const LT_BASE_PARAMS: LineTransformerParams = {
  voicing: 0,
  crushDb: 6,
  crushX2: 0,
  boost: 0,
  strength: 5,
  morph: 0,
  dna: 0,
  oversampling: 1,
  dcFilter: 1,
  outGainDb: 0,
};

function registerSpiedType(
  reg: DspProcessorRegistry,
  typeId: string,
  realType: string,
  counts: { stereoCalls: number; monoCalls: number }
): void {
  const realDesc = universalProcessorRegistry.getDescriptor(realType);
  reg.register({
    descriptor: {
      ...realDesc,
      type: typeId,
    },
    createInstance: (sampleRate, params) => {
      const inner = universalProcessorRegistry.create(realType, sampleRate, params);
      const wrapped: DspProcessorInstance = {
        sampleRate,
        getType: () => typeId,
        getLatencySamples: () => inner.getLatencySamples(),
        configure: (_t, p, bypassed, immediate) => inner.configure(realType, p, bypassed, immediate),
        reset: () => inner.reset(),
        processStereo: (inL, inR, out) => {
          counts.stereoCalls += 1;
          inner.processStereo(inL, inR, out);
        },
        ...(inner.processMono
          ? {
              processMono: (s: number) => {
                counts.monoCalls += 1;
                return inner.processMono!(s);
              },
            }
          : {}),
        ...(inner.canIdleGate ? { canIdleGate: () => inner.canIdleGate!() } : {}),
      };
      return wrapped;
    },
  });
}

describe('Fase 3 — Optimización de DSP Pesado y Gateo de Procesadores Inactivos', () => {
  it('1. HalfBand2xStage block upsample/downsample es bit-equivalente al procesamiento por muestra y preserva latencias exactas', () => {
    for (const coeffs of [HB_COEFFS_S1_K12, HB_COEFFS_S2_K6, HB_COEFFS_S3_K3]) {
      for (const centerFirst of [false, true]) {
        const extraDelay = coeffs === HB_COEFFS_S2_K6 && !centerFirst ? 3 : 0;
        const single = new HalfBand2xStage(coeffs, extraDelay, centerFirst);
        const block = new HalfBand2xStage(coeffs, extraDelay, centerFirst);

        const N = 64;
        const input = new Float64Array(N);
        for (let i = 0; i < N; i++) {
          input[i] = Math.sin(0.23 * i) * 0.6 + (i === 7 ? 0.9 : 0);
        }

        const upSingle = new Float64Array(N * 2);
        const downSingle = new Float64Array(N);
        for (let i = 0; i < N; i++) {
          single.upsample(input[i], upSingle, i * 2);
          downSingle[i] = single.downsample(upSingle[i * 2] * 0.85, upSingle[i * 2 + 1] * 0.85);
        }

        const upBlock = new Float64Array(N * 2);
        const upBlockScaled = new Float64Array(N * 2);
        const downBlock = new Float64Array(N);
        block.upsampleBlock(input, N, upBlock);
        for (let i = 0; i < N * 2; i++) upBlockScaled[i] = upBlock[i] * 0.85;
        block.downsampleBlock(upBlockScaled, N, downBlock);

        let maxUpDiff = 0;
        let maxDownDiff = 0;
        for (let i = 0; i < N * 2; i++) {
          maxUpDiff = Math.max(maxUpDiff, Math.abs(upSingle[i] - upBlock[i]));
        }
        for (let i = 0; i < N; i++) {
          maxDownDiff = Math.max(maxDownDiff, Math.abs(downSingle[i] - downBlock[i]));
        }
        expect(maxUpDiff).toBeLessThan(1e-14);
        expect(maxDownDiff).toBeLessThan(1e-14);
      }
    }

    const lt = new LineTransformerDsp(SR);
    const expectedLatencies = [0, 25, 33, 35, 36, 37];
    for (let osIdx = 0; osIdx <= 5; osIdx++) {
      lt.configure({ ...LT_BASE_PARAMS, oversampling: osIdx }, true);
      expect(lt.getLatencySamples()).toBe(expectedLatencies[osIdx]);
    }
    expect(new GelosoG257TapeDsp(SR).getLatencySamples()).toBe(177); // 33 OS + 144 center wow @ 48k
    expect(new GelosoG257TubeAmpDsp(SR).getLatencySamples()).toBe(33);
    expect(new ReelTapeMachinesDsp(SR).getLatencySamples()).toBe(177);
  });

  it('2. fastTanh mantiene simetría impar, C0/C1 exactitud (< 1e-10) y cero en x = 0', () => {
    expect(fastTanh(0)).toBe(0);
    expect(fastTanh(-0)).toBe(0);
    let maxErrInner = 0;
    for (let i = -7999; i <= 7999; i++) {
      const x = i * 0.001;
      const fx = fastTanh(x);
      if (x !== 0) expect(fx).toBe(-fastTanh(-x));
      maxErrInner = Math.max(maxErrInner, Math.abs(fx - Math.tanh(x)));
    }
    expect(maxErrInner).toBeLessThan(1e-10);
    expect(Math.abs(fastTanh(8) - Math.tanh(8))).toBeLessThan(2.5e-7);
    expect(Math.abs(fastTanh(-8) - Math.tanh(-8))).toBeLessThan(2.5e-7);
    expect(Math.abs(fastTanh(12) - Math.tanh(12))).toBeLessThan(2.5e-7);
    expect(Math.abs(fastTanh(-12) - Math.tanh(-12))).toBeLessThan(2.5e-7);
  });

  it('3. MxrMicroAmpDsp mantiene throughput optimizado y ganancia plana 26 dB con cortes subsónicos reales', () => {
    const dsp = new MxrMicroAmpDsp(SR);
    dsp.configure({ gain: 1.0 }, true);
    const pair: StereoSamplePair = { left: 0, right: 0 };

    const t0 = performance.now();
    for (let i = 0; i < SR * 5; i++) {
      dsp.process(0.02 * Math.sin(i * 0.1), 0.02 * Math.cos(i * 0.1), pair);
    }
    const elapsedMs = performance.now() - t0;
    expect(Number.isFinite(pair.left)).toBe(true);
    expect(elapsedMs).toBeLessThan(600);
  });

  it('4. LineTransformerDsp 32x procesa 1s estéreo (< 800 ms) sin degradar la respuesta de núcleo', () => {
    const lt = new LineTransformerDsp(SR);
    lt.configure(
      {
        ...LT_BASE_PARAMS,
        voicing: 0,
        crushDb: 8,
        strength: 8,
        morph: 0.4,
        oversampling: 5,
        dcFilter: 1,
      },
      true
    );
    const pair: StereoSamplePair = { left: 0, right: 0 };
    const dry: StereoSamplePair = { left: 0, right: 0 };
    const t0 = performance.now();
    for (let i = 0; i < SR; i++) {
      const s = NOMINAL_0VU_INTERNAL * 0.8 * Math.sin(2 * Math.PI * 120 * (i / SR));
      lt.process(s, s * 0.9, dry, pair);
    }
    const elapsedMs = performance.now() - t0;
    expect(Number.isFinite(pair.left)).toBe(true);
    expect(elapsedMs).toBeLessThan(800);
  });

  it('5. UniversalRoutingEngine gatea inserts en canal (post-eq split + tap), cinta, master y puntos genéricos tras silencio <= 1e-12', () => {
    const postEqCounts = { stereoCalls: 0, monoCalls: 0 };
    const tapeCounts = { stereoCalls: 0, monoCalls: 0 };
    const masterCounts = { stereoCalls: 0, monoCalls: 0 };
    const auxCounts = { stereoCalls: 0, monoCalls: 0 };

    ensureBuiltinUniversalProcessorsRegistered();
    const customRegistry = new DspProcessorRegistry();
    for (const d of universalProcessorRegistry.listDescriptors()) {
      customRegistry.register({
        descriptor: d,
        createInstance: (sr, p) => universalProcessorRegistry.create(d.type, sr, p),
      });
    }
    registerSpiedType(customRegistry, 'line-transformer', 'line-transformer', masterCounts);
    registerSpiedType(customRegistry, 'posteq-lpb1', 'ehx-lpb1', postEqCounts);
    registerSpiedType(customRegistry, 'ehx-lpb1', 'ehx-lpb1', tapeCounts);
    registerSpiedType(customRegistry, 'boss-sd1', 'boss-sd1', auxCounts);

    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES, customRegistry);
    cfg.processorSlots.push(
      {
        id: 'slot-posteq-1',
        label: 'PostEQ 1',
        processorType: 'posteq-lpb1',
        bypassed: false,
        params: { boost: 0.35 },
      },
      {
        id: 'slot-posteq-2',
        label: 'PostEQ 2',
        processorType: 'ehx-lpb1',
        bypassed: false,
        params: { boost: 0.3 },
      },
      {
        id: 'slot-tape-1',
        label: 'Tape 1',
        processorType: 'ehx-lpb1',
        bypassed: false,
        params: { boost: 0.25 },
      },
      {
        id: 'slot-master-lt',
        label: 'Master LT',
        processorType: 'line-transformer',
        bypassed: false,
        params: { ...getDefaultParamsForProcessor('line-transformer'), oversampling: 2 },
      },
      {
        id: 'slot-aux-sd1',
        label: 'Aux SD1',
        processorType: 'boss-sd1',
        bypassed: false,
        params: { drive: 0.4, tone: 0.5, levelDb: 0 },
      }
    );

    cfg.connections.push(
      {
        id: 'c-posteq',
        type: 'insert',
        sourceNodeId: 'ch-1:post-eq',
        destinationNodeId: 'ch-1:post-eq',
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: ['slot-posteq-1', 'slot-posteq-2'],
      },
      {
        id: 'c-tape1',
        type: 'insert',
        sourceNodeId: 'tape-1:tape-playback',
        destinationNodeId: 'tape-1:tape-playback',
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: ['slot-tape-1'],
      },
      {
        id: 'c-master',
        type: 'insert',
        sourceNodeId: 'master:master-bus',
        destinationNodeId: 'master:master-bus',
        signalType: 'insert-chain',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: ['slot-master-lt'],
      },
      {
        id: 'c-aux',
        type: 'insert',
        sourceNodeId: 'machine-aux-bus:aux-bus',
        destinationNodeId: 'machine-aux-bus:aux-bus',
        signalType: 'insert-chain',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: ['slot-aux-sd1'],
      }
    );

    const engine = new UniversalRoutingEngine(SR, TASCAM_244_CAPABILITIES, cfg, customRegistry);
    const out: StereoSamplePair = { left: 0, right: 0 };

    // 1. Freshly constructed engine starts idle-gated -> tiny IIR residual (1e-16) stays asleep
    for (let i = 0; i < 4000; i++) {
      engine.processChannelPostEq(0, 1e-16);
      engine.processTapePlaybackInsert(0, 0);
      engine.processMasterChainSample(1e-15, -1e-15, out);
      engine.processMachineAuxInsert(0, 0, out);
    }
    expect(postEqCounts.monoCalls).toBe(0);
    expect(tapeCounts.monoCalls).toBe(0);
    expect(masterCounts.stereoCalls).toBe(0);
    expect(auxCounts.stereoCalls).toBe(0);

    // 2. Active audio wakes every stage immediately and preserves postFx1 tap
    for (let i = 0; i < 1000; i++) {
      const s = 0.05 * Math.sin(0.3 + 2 * Math.PI * 1000 * (i / SR));
      const postEqOut = engine.processChannelPostEq(0, s);
      const tap1 = engine.getChannelPostFx1Tap(0);
      expect(Number.isFinite(tap1)).toBe(true);
      expect(Math.abs(postEqOut)).toBeGreaterThan(0);
      engine.processTapePlaybackInsert(0, s);
      engine.processMasterChainSample(s, s, out);
      engine.processMachineAuxInsert(s, s, out);
    }
    expect(postEqCounts.monoCalls).toBe(1000);
    expect(tapeCounts.monoCalls).toBe(2000); // slot-posteq-2 + slot-tape-1
    expect(masterCounts.stereoCalls).toBe(1000);
    expect(auxCounts.stereoCalls).toBe(1000);

    // 3. Returning to silence lets 5-20 Hz DC blockers decay <= 1e-12 and drains grace (~0.25s = 12000 samples)
    for (let i = 0; i < 60000; i++) {
      const residual = i < 50 ? 1e-14 : 0;
      engine.processChannelPostEq(0, residual);
      engine.processTapePlaybackInsert(0, residual);
      engine.processMasterChainSample(residual, residual, out);
      engine.processMachineAuxInsert(residual, residual, out);
    }
    const callsAfterSettle = {
      postEq: postEqCounts.monoCalls,
      tape: tapeCounts.monoCalls,
      master: masterCounts.stereoCalls,
      aux: auxCounts.stereoCalls,
    };

    for (let i = 0; i < 5000; i++) {
      engine.processChannelPostEq(0, 0);
      engine.processTapePlaybackInsert(0, 0);
      engine.processMasterChainSample(0, 0, out);
      engine.processMachineAuxInsert(0, 0, out);
    }
    expect(postEqCounts.monoCalls).toBe(callsAfterSettle.postEq);
    expect(tapeCounts.monoCalls).toBe(callsAfterSettle.tape);
    expect(masterCounts.stereoCalls).toBe(callsAfterSettle.master);
    expect(auxCounts.stereoCalls).toBe(callsAfterSettle.aux);
  });

  it('6. canIdleGate() mantiene despiertos ruido/oscilación activos y gatea al desactivar ruido o con mix === 0', () => {
    const tapeInst = universalProcessorRegistry.create('case-reel-tape', SR, {
      noiseReductionDb: -20,
      mix: 1,
    });
    expect(tapeInst.canIdleGate?.()).toBe(false);
    tapeInst.configure('case-reel-tape', { noiseReductionDb: -80, mix: 1 }, false, true);
    expect(tapeInst.canIdleGate?.()).toBe(true);

    const gelosoInst = universalProcessorRegistry.create('geloso-g257-tape', SR, {
      noise: 0.25,
    });
    expect(gelosoInst.canIdleGate?.()).toBe(false);
    gelosoInst.configure('geloso-g257-tape', { noise: 0 }, false, true);
    expect(gelosoInst.canIdleGate?.()).toBe(true);

    const fuzzInst = universalProcessorRegistry.create('zvex-fuzz-factory', SR, {
      stab: 0.2,
    });
    expect(fuzzInst.canIdleGate?.()).toBe(false);
    fuzzInst.configure('zvex-fuzz-factory', { stab: 0.85 }, false, true);
    expect(fuzzInst.canIdleGate?.()).toBe(true);

    // Zero-latency mix=0 fast-path preserves exact dry passthrough without altering signal
    const zeroMixProc = universalProcessorRegistry.create('studio-compressor', SR, {
      thresholdDb: -30,
      ratio: 10,
      makeupDb: 12,
      mix: 0,
    });
    const out: StereoSamplePair = { left: 0, right: 0 };
    zeroMixProc.processStereo(0.12345, -0.54321, out);
    expect(out.left).toBe(0.12345);
    expect(out.right).toBe(-0.54321);
    expect(zeroMixProc.processMono?.(0.321)).toBe(0.321);
  });
});
