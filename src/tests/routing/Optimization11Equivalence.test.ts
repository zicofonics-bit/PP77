import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassettePhysicalLengthMeters,
  TASCAM_244_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TransportEngine } from '../../engine/TransportEngine';
import { FOSTEX_250_HARDWARE_CONFIG } from '../../machines/fostex250/Fostex250Config';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  createDefaultUniversalRoutingConfig,
  SOURCE_IDX_CH_BASE,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import {
  type CaseAutomationState,
  createDefaultAutomationState,
  upsertAutomationPoint,
} from '../../session/CaseAutomation';
import { ChannelMixerState } from '../../session/Session';

const SR = 48000;

function makeChannel(
  id: 1 | 2 | 3 | 4,
  overrides: Partial<ChannelMixerState> = {}
): ChannelMixerState {
  return {
    id,
    inputSelect: 'mic-line',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.75,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    busAssignGroup: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
    ...overrides,
  };
}

function makeRichRoutingConfig(): UniversalRoutingGraphConfig {
  const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities);

  const setSlot = (
    id: string,
    processorType: string,
    bypassed: boolean,
    params: Record<string, number>
  ) => {
    const slot = cfg.processorSlots.find((s) => s.id === id);
    if (slot) {
      slot.processorType = processorType;
      slot.bypassed = bypassed;
      slot.params = { ...params };
    }
  };

  setSlot('slot-ch1-access', 'parametric-bus-eq', false, {
    lowFreqHz: 110,
    lowGainDb: 2.5,
    highFreqHz: 4800,
    highGainDb: -1.5,
    outputGainDb: 0,
  });
  setSlot('slot-ch1-posteq-1', 'opto-compressor', false, {
    thresholdDb: -18,
    ratio: 3,
    attackMs: 12,
    releaseMs: 90,
    makeupDb: 1.5,
  });
  setSlot('slot-fx1-reverb', 'vintage-spring-reverb', false, {
    decay: 0.45,
    tone: 0.6,
    mix: 0.85,
  });
  setSlot('slot-sub1-comp', 'opto-compressor', false, {
    thresholdDb: -16,
    ratio: 4,
    attackMs: 10,
    releaseMs: 80,
    makeupDb: 1,
  });
  setSlot('slot-master-eq', 'parametric-bus-eq', false, {
    lowFreqHz: 95,
    lowGainDb: 1.5,
    highFreqHz: 8500,
    highGainDb: 1.2,
    outputGainDb: 0,
  });
  setSlot('slot-master-sat', 'brickwall-limiter', false, {
    ceilingDb: -1.5,
    releaseMs: 60,
  });

  const ret1 = cfg.returns.find((r) => r.id === 'return-1');
  if (ret1) {
    ret1.volume = 0.9;
  }

  cfg.connections.push({
    id: 'conn-send-ch1-fx-bus-1',
    type: 'send',
    sourceNodeId: 'ch-1',
    destinationNodeId: 'fx-bus-1',
    signalType: 'audio',
    channelFormat: 'mono',
    conversionMode: 'auto',
    enabled: true,
    chainBypassed: false,
    virtualExternal: false,
    params: { gain: 0.6, pan: 0, preFader: false },
  });

  const sub1 = cfg.buses.find((b) => b.id === 'sub-1');
  if (sub1) {
    sub1.muted = false;
    sub1.gain = 0.85;
  }

  cfg.connections.push({
    id: 'conn-send-ch2-sub1',
    type: 'send',
    sourceNodeId: 'ch-2',
    destinationNodeId: 'sub-1',
    signalType: 'audio',
    channelFormat: 'mono',
    conversionMode: 'auto',
    enabled: true,
    chainBypassed: false,
    virtualExternal: false,
    params: { gain: 0.75, pan: -0.25, preFader: false },
  });

  // Bypassed bus (should remain excluded from active evaluation without affecting signal)
  const fx2 = cfg.buses.find((b) => b.id === 'fx-bus-2');
  if (fx2) {
    fx2.chainBypassed = true;
    fx2.muted = false;
  }

  return cfg;
}

function buildKernelAndInputs(
  totalSamples: number,
  opts: { hardware?: typeof TASCAM_244_HARDWARE_CONFIG; withChannelMonitor?: boolean } = {}
) {
  const hw = opts.hardware ?? TASCAM_244_HARDWARE_CONFIG;
  const cassetteLengthMeters = getCassettePhysicalLengthMeters('C-60');
  const tape = new SparseTapeMedium(cassetteLengthMeters, hw.tapeSpeed.nominalSpeedMetersPerSec, SR);
  const transport = new TransportEngine(cassetteLengthMeters, hw.transport, TASCAM_244_CASSETTE_FORMAT);
  transport.pressPlay();

  const kernel = new Tascam244DspKernel(SR, tape, transport, hw);
  kernel.setChannelState(
    0,
    makeChannel(1, {
      inputSelect: 'mic-line',
      fader: 0.72,
      pan: -0.35,
      busLAssign: 1,
      monitorEnabled: opts.withChannelMonitor ?? false,
      monitorLevel: opts.withChannelMonitor ? 0.55 : 0,
    }),
    true
  );
  kernel.setChannelState(
    1,
    makeChannel(2, {
      inputSelect: 'mic-line',
      fader: 0.68,
      pan: 0.35,
      busRAssign: 2,
    }),
    true
  );
  kernel.setChannelState(
    2,
    makeChannel(3, {
      inputSelect: 'off', // Disconnected channel
      fader: 0.8,
    }),
    true
  );
  kernel.setChannelState(
    3,
    makeChannel(4, {
      inputSelect: 'mic-line', // Silent channel
      fader: 0.7,
    }),
    true
  );

  const inputs: Float32Array[] = [
    new Float32Array(totalSamples),
    new Float32Array(totalSamples),
    new Float32Array(totalSamples),
    new Float32Array(totalSamples),
  ];
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SR;
    inputs[0][i] = 0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.08 * Math.cos(2 * Math.PI * 1320 * t);
    inputs[1][i] = 0.22 * Math.sin(2 * Math.PI * 330 * t);
    inputs[2][i] = 0.9; // Must be ignored because ch 3 is inputSelect: 'off'
    inputs[3][i] = 0; // Silent channel
  }

  return { kernel, transport, tape, inputs };
}

function runInChunks(
  kernel: Tascam244DspKernel,
  inputs: readonly Float32Array[],
  chunkSizes: number[]
): { outL: Float32Array; outR: Float32Array; lineL: Float32Array; lineR: Float32Array } {
  const total = inputs[0].length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  const lineL = new Float32Array(total);
  const lineR = new Float32Array(total);

  let offset = 0;
  let chunkIdx = 0;
  while (offset < total) {
    const size = Math.min(chunkSizes[chunkIdx % chunkSizes.length], total - offset);
    chunkIdx++;
    const subIn = inputs.map((buf) => buf.subarray(offset, offset + size));
    const subOutL = new Float32Array(size);
    const subOutR = new Float32Array(size);
    const subLineL = new Float32Array(size);
    const subLineR = new Float32Array(size);
    kernel.processBlock({
      inputs: subIn,
      outputs: [subOutL, subOutR],
      lineOut: [subLineL, subLineR],
      blockSize: size,
    });
    outL.set(subOutL, offset);
    outR.set(subOutR, offset);
    lineL.set(subLineL, offset);
    lineR.set(subLineR, offset);
    offset += size;
  }

  return { outL, outR, lineL, lineR };
}

describe('Optimización 11: Equivalencia numérica y funcional del routing por bloques', () => {
  it('processMasterChainBlock coincide bit-exacto/numéricamente con processMasterChainSample en bloques irregulares y silencio', () => {
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities);
    const eqSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-eq')!;
    eqSlot.bypassed = false;
    eqSlot.params = { lowFreqHz: 100, lowGainDb: 2.2, highFreqHz: 7500, highGainDb: -1.8, outputGainDb: 0.5 };
    const satSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    satSlot.bypassed = false;
    satSlot.processorType = 'parametric-bus-eq';
    satSlot.params = { lowFreqHz: 200, lowGainDb: -1.0, highFreqHz: 4000, highGainDb: 1.5, outputGainDb: 0 };

    const engSample = new UniversalRoutingEngine(SR, TASCAM_244_HARDWARE_CONFIG.capabilities, cfg);
    const engBlock = new UniversalRoutingEngine(SR, TASCAM_244_HARDWARE_CONFIG.capabilities, cfg);

    const n = 273; // Bloque impar / parcial
    const inL = new Float64Array(n);
    const inR = new Float64Array(n);
    for (let i = 0; i < 160; i++) {
      inL[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR);
      inR[i] = 0.25 * Math.cos((2 * Math.PI * 550 * i) / SR);
    }

    const refL = new Float64Array(n);
    const refR = new Float64Array(n);
    const pair = { left: 0, right: 0 };
    for (let i = 0; i < n; i++) {
      engSample.processMasterChainSample(inL[i], inR[i], pair);
      refL[i] = pair.left;
      refR[i] = pair.right;
    }

    const blkL = new Float64Array(inL);
    const blkR = new Float64Array(inR);
    // Procesar en bloques parciales asimétricos (37, 1, 99, 136)
    engBlock.processMasterChainBlock(blkL, blkR, 37, 0);
    engBlock.processMasterChainBlock(blkL, blkR, 1, 37);
    engBlock.processMasterChainBlock(blkL, blkR, 99, 38);
    engBlock.processMasterChainBlock(blkL, blkR, n - 137, 137);

    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(blkL[i] - refL[i]), Math.abs(blkR[i] - refR[i]));
    }
    expect(maxDiff).toBeLessThan(1e-12);

    const telRef = engSample.getMasterTelemetryLevels();
    const telBlk = engBlock.getMasterTelemetryLevels();
    expect(Math.abs(telBlk.inputL - telRef.inputL)).toBeLessThan(1e-12);
    expect(Math.abs(telBlk.inputR - telRef.inputR)).toBeLessThan(1e-12);
    expect(Math.abs(telBlk.outputL - telRef.outputL)).toBeLessThan(1e-12);
    expect(Math.abs(telBlk.outputR - telRef.outputR)).toBeLessThan(1e-12);
  });

  it('mantiene equivalencia exacta entre bloques irregulares/parciales y bloque único con buses, retornos, inserts, PDC, canales desconectados y bypass', () => {
    const total = 640;
    const cfg = makeRichRoutingConfig();

    const a = buildKernelAndInputs(total, { withChannelMonitor: true });
    const b = buildKernelAndInputs(total, { withChannelMonitor: true });
    a.kernel.setUniversalRoutingConfig(cfg, true);
    b.kernel.setUniversalRoutingConfig(cfg, true);

    const resSingle = runInChunks(a.kernel, a.inputs, [640]);
    const resIrregular = runInChunks(b.kernel, b.inputs, [1, 17, 37, 128, 3, 211]);

    let maxMonitorDiff = 0;
    let maxLineDiff = 0;
    for (let i = 0; i < total; i++) {
      maxMonitorDiff = Math.max(
        maxMonitorDiff,
        Math.abs(resSingle.outL[i] - resIrregular.outL[i]),
        Math.abs(resSingle.outR[i] - resIrregular.outR[i])
      );
      maxLineDiff = Math.max(
        maxLineDiff,
        Math.abs(resSingle.lineL[i] - resIrregular.lineL[i]),
        Math.abs(resSingle.lineR[i] - resIrregular.lineR[i])
      );
    }

    expect(maxMonitorDiff).toBeLessThan(1e-6);
    expect(maxLineDiff).toBeLessThan(1e-6);

    // Verificar que realmente hay señal útil generada por routing/inserts
    let lineEnergy = 0;
    for (let i = 0; i < total; i++) lineEnergy += resSingle.lineL[i] ** 2;
    expect(Math.sqrt(lineEnergy / total)).toBeGreaterThan(0.01);
  });

  it('preserva automatización dinámica entre bloques y dentro del bloque (16 samples) para sends, master insert bypass/params y retornos', () => {
    const total = 512;
    const cfg = makeRichRoutingConfig();
    let autoState: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    autoState = upsertAutomationPoint(autoState, 'ch:1:fxSendA', 0, 0.0);
    autoState = upsertAutomationPoint(autoState, 'ch:1:fxSendA', 0.0005, 0.85);
    autoState = upsertAutomationPoint(autoState, 'master:insertChainBypass', 0, 0);
    autoState = upsertAutomationPoint(autoState, 'master:insertChainBypass', 0.00025, 1);
    autoState = upsertAutomationPoint(autoState, 'fx:slot-master-eq:lowGainDb', 0, -3);
    autoState = upsertAutomationPoint(autoState, 'fx:slot-master-eq:lowGainDb', 0.0006, 4);
    autoState = upsertAutomationPoint(autoState, 'ch:2:monitorLevel', 0, 0);
    autoState = upsertAutomationPoint(autoState, 'ch:2:monitorLevel', 0.0002, 0.7);

    const kSingle = buildKernelAndInputs(total);
    const kSplit16 = buildKernelAndInputs(total);
    const kOdd = buildKernelAndInputs(total);

    for (const entry of [kSingle, kSplit16, kOdd]) {
      entry.kernel.setUniversalRoutingConfig(cfg, true);
      entry.kernel.setAutomationState(autoState);
    }

    const rSingle = runInChunks(kSingle.kernel, kSingle.inputs, [256]);
    const rSplit16 = runInChunks(kSplit16.kernel, kSplit16.inputs, [16]);
    const rOdd = runInChunks(kOdd.kernel, kOdd.inputs, [37, 19, 64, 11]);

    let diff16 = 0;
    let diffOdd = 0;
    for (let i = 0; i < total; i++) {
      diff16 = Math.max(
        diff16,
        Math.abs(rSingle.outL[i] - rSplit16.outL[i]),
        Math.abs(rSingle.lineL[i] - rSplit16.lineL[i]),
        Math.abs(rSingle.lineR[i] - rSplit16.lineR[i])
      );
      diffOdd = Math.max(
        diffOdd,
        Math.abs(rSingle.outL[i] - rOdd.outL[i]),
        Math.abs(rSingle.lineL[i] - rOdd.lineL[i]),
        Math.abs(rSingle.lineR[i] - rOdd.lineR[i])
      );
    }

    expect(diff16).toBeLessThan(1e-6);
    expect(diffOdd).toBeLessThan(1e-6);
  });

  it('limpia correctamente acumuladores al desconectar envíos dinámicamente y mantiene paridad en Fostex 250 (record-bus inserts)', () => {
    // 1. Limpieza dinámica en UniversalRoutingEngine al pasar de envío activo a desconectado
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities);
    const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'parametric-bus-eq';
    fx1Slot.bypassed = false;
    fx1Slot.params = { lowFreqHz: 120, lowGainDb: 0, highFreqHz: 5000, highGainDb: 0, outputGainDb: 0 };
    const ret1 = cfg.returns.find((r) => r.id === 'return-1')!;
    ret1.volume = 0.9;
    cfg.connections.push({
      id: 'conn-send-ch1-fx-bus-1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'audio',
      channelFormat: 'mono',
      conversionMode: 'auto',
      enabled: true,
      chainBypassed: false,
      virtualExternal: false,
      params: { gain: 0.8, pan: 0, preFader: false },
    });

    const engine = new UniversalRoutingEngine(SR, TASCAM_244_HARDWARE_CONFIG.capabilities, cfg);
    engine.beginSampleFrame();
    engine.emitIndexedSourceSignal(SOURCE_IDX_CH_BASE, 0.5, 0.5, 'mono');
    const activeOut = engine.processUniversalBusesAndReturnsSample();
    expect(Math.abs(activeOut.auxReturnL)).toBeGreaterThan(0.1);

    // Desconectar envío: no debe quedar residuo en busAccumL/R de frames posteriores
    engine.updateConnectionParams('conn-send-ch1-fx-bus-1', { enabled: false, gain: 0 });
    for (let s = 0; s < 512; s++) {
      engine.beginSampleFrame();
      engine.emitIndexedSourceSignal(SOURCE_IDX_CH_BASE, 0.5, 0.5, 'mono');
      engine.processUniversalBusesAndReturnsSample();
    }
    engine.beginSampleFrame();
    const silentOut = engine.processUniversalBusesAndReturnsSample();
    expect(Math.abs(silentOut.auxReturnL)).toBeLessThan(1e-6);
    expect(Math.abs(silentOut.auxReturnR)).toBeLessThan(1e-6);

    // 2. Equivalencia en Fostex 250 con record arming + machine-bus insert
    const total = 256;
    const fCfg = createDefaultUniversalRoutingConfig(FOSTEX_250_HARDWARE_CONFIG.capabilities);
    fCfg.processorSlots.push({
      id: 'slot-fostex-bus-l',
      label: 'Fostex Bus L EQ',
      processorType: 'parametric-bus-eq',
      bypassed: false,
      params: { lowFreqHz: 120, lowGainDb: 1.5, highFreqHz: 5000, highGainDb: -1.0, outputGainDb: 0 },
    });
    fCfg.connections.push({
      id: 'conn-insert-fostex-bus-l',
      type: 'insert',
      sourceNodeId: 'machine-bus-l:pre-record-bus',
      destinationNodeId: 'machine-bus-l:pre-record-bus',
      signalType: 'insert-chain',
      channelFormat: 'mono',
      conversionMode: 'auto',
      enabled: true,
      chainBypassed: false,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
      processorSlotIds: ['slot-fostex-bus-l'],
    });

    const fa = buildKernelAndInputs(total, { hardware: FOSTEX_250_HARDWARE_CONFIG });
    const fb = buildKernelAndInputs(total, { hardware: FOSTEX_250_HARDWARE_CONFIG });
    for (const f of [fa, fb]) {
      f.kernel.setUniversalRoutingConfig(fCfg, true);
      f.kernel.setChannelState(
        0,
        makeChannel(1, { inputSelect: 'mic-line', fader: 0.75, busAssignGroup: '1-2', busLAssign: 1 }),
        true
      );
      f.kernel.setFostexTrackRecStates(['record', 'safe', 'safe', 'safe']);
      f.transport.pressRecord();
    }

    const rF1 = runInChunks(fa.kernel, fa.inputs, [256]);
    const rF2 = runInChunks(fb.kernel, fb.inputs, [19, 45, 64]);

    let fDiff = 0;
    for (let i = 0; i < total; i++) {
      fDiff = Math.max(
        fDiff,
        Math.abs(rF1.outL[i] - rF2.outL[i]),
        Math.abs(rF1.lineL[i] - rF2.lineL[i]),
        Math.abs(rF1.lineR[i] - rF2.lineR[i])
      );
    }
    expect(fDiff).toBeLessThan(1e-6);
  });
});
