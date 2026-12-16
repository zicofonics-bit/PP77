import { describe, expect, it } from 'vitest';
import { getDefaultParamsForRoute } from '../../dsp/effects/UniversalProcessorCatalog';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { listRegisteredMachines, resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import type { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import { createInitialSessionForMachine } from '../../session/Session';

const ALL_MACHINE_IDS: MachineId[] = listRegisteredMachines().map((m) => m.machineId);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function measureWorkletStopIdle(machineId: MachineId, blocks = 3000, blockSize = 128) {
  const sr = 48000;
  const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
  const core = new WorkletProcessorCore(
    sr,
    () => {},
    hardwareConfig.cassette.defaultFormatSpec.physicalLengthMeters?.['C-60'] ?? 85.725,
    machineId
  );
  const session = createInitialSessionForMachine({
    id: `bench-${machineId}`,
    cassetteId: `cas-${machineId}`,
    machineId,
    sampleRate: sr,
  });
  core.handleMessage({
    type: 'initState',
    machineId,
    sampleRate: sr,
    totalLengthMeters: 85.725,
    channels: session.mixer.channels,
    recordingMode: session.recordingMode,
    monitoringMode: session.monitoringMode,
    dbxEnabled: session.mixer.dbxGlobalEnabled,
    masterFader: session.mixer.masterFader,
    auxReturnGain: 0,
    auxLoopback: false,
    phonesLevel: 0,
    availablePhysicalInputs: 0,
    cassetteProfile: {
      formulationId: 'tdk-sa',
      biasOffset: 0.5,
      coercivityRetention: 1.0,
      defects: [],
    },
    transportSnapshot: session.transport,
    universalRouting: session.universalRouting,
  });

  const inBus = Array.from({ length: 6 }, () => new Float32Array(blockSize));
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);

  for (let b = 0; b < 512; b++) {
    core.process(inBus, outL, outR, blockSize);
  }

  const times: number[] = new Array(blocks);
  const heapBefore = process.memoryUsage().heapUsed;
  const tStartAll = performance.now();
  for (let b = 0; b < blocks; b++) {
    const t0 = performance.now();
    core.process(inBus, outL, outR, blockSize);
    times[b] = performance.now() - t0;
  }
  const totalMs = performance.now() - tStartAll;
  const heapAfter = process.memoryUsage().heapUsed;
  const sorted = [...times].sort((a, b) => a - b);
  const avgMs = totalMs / blocks;
  const budgetMs = (blockSize / sr) * 1000;
  return {
    machineId,
    avgMs: Number(avgMs.toFixed(5)),
    p95Ms: Number(percentile(sorted, 0.95).toFixed(5)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(5)),
    cpuPct: Number(((avgMs / budgetMs) * 100).toFixed(3)),
    heapDeltaKb: Number(((heapAfter - heapBefore) / 1024).toFixed(2)),
    poolStats: {
      poolSize: ((core.getKernel().routingEngine as unknown) as { processorPool?: Map<string, unknown> }).processorPool?.size ?? -1,
      activeChains: core.getKernel().routingEngine.getActiveChainCount(),
    },
  };
}

function measureFxLoad(activeCount: 0 | 5 | 10 | 15, blocks = 1000) {
  const sr = 48000;
  const blockSize = 128;
  const { hardwareConfig } = resolveMachineHardwareConfig('tascam-246');
  const tape = new SparseTapeMedium(85.725, hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec, sr);
  for (let t = 0; t < 4; t++) {
    for (let i = 0; i < 48000; i++) {
      tape.writeSample(t, i, 0.1 * Math.sin((2 * Math.PI * (220 + t * 110) * i) / sr));
    }
  }
  const tr = new TransportEngine(85.725, hardwareConfig.transport);
  const kernel = new Tascam244DspKernel(sr, tape, tr, hardwareConfig);
  const session = createInitialSessionForMachine({
    id: 'fx-bench',
    cassetteId: 'cas-fx-bench',
    machineId: 'tascam-246',
    sampleRate: sr,
  });
  for (let c = 0; c < 4; c++) {
    kernel.setChannelState(c, { ...session.mixer.channels[c], inputSelect: 'tape', fader: 0.75 }, true);
  }
  kernel.setMasterFader(0.75, true);

  const routing: UniversalRoutingGraphConfig = createDefaultUniversalRoutingConfig(hardwareConfig.capabilities);
  const fxTypes = [
    'studio-eq',
    'studio-compressor',
    'chorus',
    'boss-dd3',
    'studio-plate-reverb',
    'console-eq',
    'svf-filter',
    'line-transformer',
    'tube-saturation',
    'tape-saturator',
    'phaser',
    'flanger',
    'boss-dm2',
    'mastering-limiter',
    'yamaha-spx90',
  ] as const;

  let enabledSoFar = 0;
  for (const slot of routing.processorSlots) {
    if (enabledSoFar < activeCount) {
      const t = fxTypes[enabledSoFar % fxTypes.length];
      slot.processorType = t;
      slot.bypassed = false;
      slot.params = { ...getDefaultParamsForRoute(t, 'insert'), mix: 0.6 };
      enabledSoFar++;
    }
  }
  kernel.setUniversalRoutingConfig(routing, true);
  tr.pressPlay();

  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);
  const zeros = Array.from({ length: 6 }, () => new Float32Array(blockSize));
  const ctx = {
    blockSize,
    inputs: zeros,
    outputs: [outL, outR] as [Float32Array, Float32Array],
  };
  for (let b = 0; b < 64; b++) {
    kernel.processBlock(ctx);
  }
  const t0 = performance.now();
  for (let b = 0; b < blocks; b++) {
    kernel.processBlock(ctx);
  }
  const elapsed = performance.now() - t0;
  const avgMs = elapsed / blocks;
  const budgetMs = (blockSize / sr) * 1000;
  return {
    activeCount,
    avgMs: Number(avgMs.toFixed(4)),
    cpuPct: Number(((avgMs / budgetMs) * 100).toFixed(2)),
    slotCount: routing.processorSlots.length,
    poolSize: ((kernel.routingEngine as unknown) as { processorPool?: Map<string, unknown> }).processorPool?.size ?? -1,
    activeChains: kernel.routingEngine.getActiveChainCount(),
  };
}

describe('ETAPA 2 — Benchmarks de Optimización (Baseline & Verificación)', () => {
  it('mide STOP idle across all 8 machines, FX scaling (0/5/10/15), and AudioEngine boot + 8-machine switch heap', () => {
    const idleResults = ALL_MACHINE_IDS.map((m) => measureWorkletStopIdle(m, 3000, 128));
    console.log('[STAGE2 BENCH IDLE]', JSON.stringify(idleResults));

    const fxScaling = ([0, 5, 10, 15] as const).map((n) => measureFxLoad(n, 1000));
    console.log('[STAGE2 BENCH FX]', JSON.stringify(fxScaling));

    const tBoot0 = performance.now();
    const heapBoot0 = process.memoryUsage().heapUsed;
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const bootMs = Number((performance.now() - tBoot0).toFixed(2));
    const heapAfterBoot = process.memoryUsage().heapUsed;

    for (const m of ALL_MACHINE_IDS) {
      engine.selectMachine(m);
    }
    const heapAfterAll8 = process.memoryUsage().heapUsed;
    console.log(
      '[STAGE2 BENCH ENGINE]',
      JSON.stringify({
        bootMs,
        bootHeapKb: Number(((heapAfterBoot - heapBoot0) / 1024).toFixed(1)),
        switchAll8HeapDeltaKb: Number(((heapAfterAll8 - heapAfterBoot) / 1024).toFixed(1)),
      })
    );
    engine.dispose();

    expect(idleResults.length).toBe(8);
    expect(fxScaling.length).toBe(4);
  }, 60000);
});
