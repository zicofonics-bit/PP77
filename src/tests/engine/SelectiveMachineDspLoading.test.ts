import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import {
  type WorkletInboundMessage,
  WorkletProcessorCore,
} from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';

const ALL_MACHINES: readonly MachineId[] = [
  'teac-144',
  'tascam-244',
  'tascam-246',
  'fostex-250',
  'yamaha-mt44',
  'clarion-5500',
  'fostex-x15',
  'cutec-mr402',
];

function createIsolatedKernel(machineId: MachineId, sampleRate = 48000): Tascam244DspKernel {
  const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
  const lenMeters = getCassettePhysicalLengthMetersForFormat(
    hardwareConfig.cassette.defaultLengthCode,
    hardwareConfig.cassette.defaultFormatSpec
  );
  const tape = new SparseTapeMedium(
    lenMeters,
    hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
    sampleRate,
    hardwareConfig.controls.trackCount
  );
  const secondaryTape = hardwareConfig.controls.hasSecondaryStereoDeck
    ? new SparseTapeMedium(85.725, 0.047625, sampleRate, 2)
    : null;
  const transport = new TransportEngine(
    lenMeters,
    hardwareConfig.transport,
    hardwareConfig.cassette.defaultFormatSpec,
    extractTransportControls(hardwareConfig.controls)
  );
  return new Tascam244DspKernel(sampleRate, tape, transport, hardwareConfig, secondaryTape);
}

describe('OPTIMIZACIÓN 03 — Carga selectiva de cabezales y motores DSP por máquina activa', () => {
  it('1. Instancia exclusivamente cabezales, NR y motor DSP de la máquina activa en los 8 modelos', () => {
    const expectations: Record<
      MachineId,
      {
        dedicatedSystem: 'yamaha-mt44' | 'clarion-5500' | 'fostex-x15' | 'cutec-mr402' | null;
        sharedChannels: number;
        tapeStages: number;
        permalloyHeadStages: number;
        teac144HeadStages: number;
        tascam244HeadStages: number;
        fostex250HeadStages: number;
        dbxEnc: number;
        dbxDec: number;
        dolbyBEnc: number;
        dolbyBDec: number;
        dolbyCEnc: number;
        dolbyCDec: number;
      }
    > = {
      'teac-144': {
        dedicatedSystem: null,
        sharedChannels: 4,
        tapeStages: 4,
        permalloyHeadStages: 0,
        teac144HeadStages: 12,
        tascam244HeadStages: 0,
        fostex250HeadStages: 0,
        dbxEnc: 0,
        dbxDec: 0,
        dolbyBEnc: 2,
        dolbyBDec: 4,
        dolbyCEnc: 0,
        dolbyCDec: 0,
      },
      'tascam-244': {
        dedicatedSystem: null,
        sharedChannels: 4,
        tapeStages: 4,
        permalloyHeadStages: 0,
        teac144HeadStages: 0,
        tascam244HeadStages: 12,
        fostex250HeadStages: 0,
        dbxEnc: 4,
        dbxDec: 4,
        dolbyBEnc: 0,
        dolbyBDec: 0,
        dolbyCEnc: 0,
        dolbyCDec: 0,
      },
      'tascam-246': {
        dedicatedSystem: null,
        sharedChannels: 6,
        tapeStages: 4,
        permalloyHeadStages: 4,
        teac144HeadStages: 0,
        tascam244HeadStages: 0,
        fostex250HeadStages: 0,
        dbxEnc: 4,
        dbxDec: 4,
        dolbyBEnc: 0,
        dolbyBDec: 0,
        dolbyCEnc: 0,
        dolbyCDec: 0,
      },
      'fostex-250': {
        dedicatedSystem: null,
        sharedChannels: 4,
        tapeStages: 4,
        permalloyHeadStages: 0,
        teac144HeadStages: 0,
        tascam244HeadStages: 0,
        fostex250HeadStages: 12,
        dbxEnc: 0,
        dbxDec: 0,
        dolbyBEnc: 0,
        dolbyBDec: 0,
        dolbyCEnc: 4,
        dolbyCDec: 4,
      },
      'yamaha-mt44': {
        dedicatedSystem: 'yamaha-mt44',
        sharedChannels: 0,
        tapeStages: 0,
        permalloyHeadStages: 0,
        teac144HeadStages: 0,
        tascam244HeadStages: 0,
        fostex250HeadStages: 0,
        dbxEnc: 0,
        dbxDec: 0,
        dolbyBEnc: 0,
        dolbyBDec: 0,
        dolbyCEnc: 0,
        dolbyCDec: 0,
      },
      'clarion-5500': {
        dedicatedSystem: 'clarion-5500',
        sharedChannels: 0,
        tapeStages: 0,
        permalloyHeadStages: 0,
        teac144HeadStages: 0,
        tascam244HeadStages: 0,
        fostex250HeadStages: 0,
        dbxEnc: 0,
        dbxDec: 0,
        dolbyBEnc: 0,
        dolbyBDec: 0,
        dolbyCEnc: 0,
        dolbyCDec: 0,
      },
      'fostex-x15': {
        dedicatedSystem: 'fostex-x15',
        sharedChannels: 0,
        tapeStages: 0,
        permalloyHeadStages: 0,
        teac144HeadStages: 0,
        tascam244HeadStages: 0,
        fostex250HeadStages: 0,
        dbxEnc: 0,
        dbxDec: 0,
        dolbyBEnc: 0,
        dolbyBDec: 0,
        dolbyCEnc: 0,
        dolbyCDec: 0,
      },
      'cutec-mr402': {
        dedicatedSystem: 'cutec-mr402',
        sharedChannels: 0,
        tapeStages: 0,
        permalloyHeadStages: 0,
        teac144HeadStages: 0,
        tascam244HeadStages: 0,
        fostex250HeadStages: 0,
        dbxEnc: 0,
        dbxDec: 0,
        dolbyBEnc: 0,
        dolbyBDec: 0,
        dolbyCEnc: 0,
        dolbyCDec: 0,
      },
    };

    for (const machineId of ALL_MACHINES) {
      const kernel = createIsolatedKernel(machineId);
      const res = kernel.getAllocatedDspResources();
      const exp = expectations[machineId];

      expect(res.machineId).toBe(machineId);
      expect(kernel.isDisposed()).toBe(false);
      expect(res.dedicatedSystem).toBe(exp.dedicatedSystem);
      expect(res.sharedChannels).toBe(exp.sharedChannels);
      expect(res.tapeStages).toBe(exp.tapeStages);
      expect(res.previewTapeStages).toBe(exp.tapeStages);
      expect(res.permalloyHeadStages).toBe(exp.permalloyHeadStages);
      expect(res.teac144HeadStages).toBe(exp.teac144HeadStages);
      expect(res.tascam244HeadStages).toBe(exp.tascam244HeadStages);
      expect(res.fostex250HeadStages).toBe(exp.fostex250HeadStages);

      expect(res.dbxEncoders).toBe(exp.dbxEnc);
      expect(res.dbxDecoders).toBe(exp.dbxDec);
      expect(res.previewDbxEncoders).toBe(exp.dbxEnc);

      expect(res.dolbyBEncoders).toBe(exp.dolbyBEnc);
      expect(res.dolbyBDecoders).toBe(exp.dolbyBDec);
      expect(res.previewDolbyBEncoders).toBe(exp.dolbyBEnc);

      expect(res.dolbyCEncoders).toBe(exp.dolbyCEnc);
      expect(res.dolbyCDecoders).toBe(exp.dolbyCDec);
      expect(res.previewDolbyCEncoders).toBe(exp.dolbyCEnc);

      expect(kernel.getYamahaMt44System() !== null).toBe(machineId === 'yamaha-mt44');
      expect(kernel.getClarion5500System() !== null).toBe(machineId === 'clarion-5500');
      expect(kernel.getFostexX15System() !== null).toBe(machineId === 'fostex-x15');
      expect(kernel.getCutecMr402System() !== null).toBe(machineId === 'cutec-mr402');

      kernel.dispose();
      const afterDispose = kernel.getAllocatedDspResources();
      expect(kernel.isDisposed()).toBe(true);
      expect(afterDispose.dedicatedSystem).toBeNull();
      expect(afterDispose.sharedChannels).toBe(0);
      expect(afterDispose.tapeStages).toBe(0);
      expect(afterDispose.previewTapeStages).toBe(0);
      expect(afterDispose.permalloyHeadStages).toBe(0);
      expect(afterDispose.teac144HeadStages).toBe(0);
      expect(afterDispose.tascam244HeadStages).toBe(0);
      expect(afterDispose.fostex250HeadStages).toBe(0);
      expect(afterDispose.dbxEncoders).toBe(0);
      expect(afterDispose.dolbyBDecoders).toBe(0);
      expect(afterDispose.dolbyCDecoders).toBe(0);
    }
  });

  it('2. Laboratorio Compatibility Lab carga bajo demanda decodificadores NR ajenos y los libera al volver a machine-default', () => {
    const kernel = createIsolatedKernel('tascam-244');
    expect(kernel.getAllocatedDspResources().dolbyBDecoders).toBe(0);
    expect(kernel.getAllocatedDspResources().dolbyCDecoders).toBe(0);

    const teacCfg = resolveMachineHardwareConfig('teac-144').hardwareConfig;
    const labCassette = createCassetteState({
      id: 'lab-cas',
      label: 'Lab Test',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: teacCfg,
    });
    const baseCoupling = {
      cassette: labCassette,
      activeMachineSpeedMps: 0.09525,
      experimentalLab: { enabled: true, nrDecodeOverride: 'dolby-b' as const },
    };

    kernel.configureHeadCoupling(baseCoupling);
    expect(kernel.getAllocatedDspResources().dolbyBDecoders).toBe(4);
    expect(kernel.getAllocatedDspResources().dolbyCDecoders).toBe(0);

    kernel.configureHeadCoupling({
      ...baseCoupling,
      experimentalLab: { enabled: true, nrDecodeOverride: 'dolby-c' as const },
    });
    expect(kernel.getAllocatedDspResources().dolbyBDecoders).toBe(0);
    expect(kernel.getAllocatedDspResources().dolbyCDecoders).toBe(4);

    kernel.configureHeadCoupling({
      ...baseCoupling,
      experimentalLab: { enabled: false, nrDecodeOverride: 'machine-default' as const },
    });
    expect(kernel.getAllocatedDspResources().dolbyBDecoders).toBe(0);
    expect(kernel.getAllocatedDspResources().dolbyCDecoders).toBe(0);
    expect(kernel.getAllocatedDspResources().dbxDecoders).toBe(4);

    kernel.dispose();
  });

  it('3. WorkletProcessorCore evita instanciación duplicada al arrancar y libera kernels anteriores al cambiar de máquina o disponer', () => {
    const engine = new AudioEngine(undefined, { machineId: 'clarion-5500', sampleRate: 48000 });
    const cassLen = engine.getSnapshot().cassette.totalLengthMeters;
    const core = new WorkletProcessorCore(
      48000,
      () => {},
      cassLen,
      'clarion-5500',
      { projectSampleRate: 48000 }
    );
    const bootKernel = core.getKernel();
    expect(bootKernel.getAllocatedDspResources().dedicatedSystem).toBe('clarion-5500');
    expect(bootKernel.isDisposed()).toBe(false);

    // Simular envío inicial de initState desde AudioEngine inmediatamente tras crear el Worklet
    const buildInit = engine as unknown as {
      buildInitStateMessage: (
        includeTapeChunks?: boolean,
        preserveTape?: boolean
      ) => WorkletInboundMessage;
    };
    core.handleMessage(buildInit.buildInitStateMessage(true, false));

    // No debe destruir ni reinstanciar el kernel recién creado para clarion-5500
    expect(core.getKernel()).toBe(bootKernel);
    expect(bootKernel.isDisposed()).toBe(false);

    // Cambio de máquina a yamaha-mt44 via setMachine: libera el kernel Clarion anterior
    core.handleMessage({ type: 'setMachine', machineId: 'yamaha-mt44' });
    const yamahaKernel = core.getKernel();
    expect(yamahaKernel).not.toBe(bootKernel);
    expect(bootKernel.isDisposed()).toBe(true);
    expect(bootKernel.getClarion5500System()).toBeNull();
    expect(yamahaKernel.isDisposed()).toBe(false);
    expect(yamahaKernel.getAllocatedDspResources().dedicatedSystem).toBe('yamaha-mt44');

    // Cambio a teac-144 via initState: libera el kernel Yamaha anterior
    engine.selectMachine('teac-144', { seedDemo: false });
    core.handleMessage(buildInit.buildInitStateMessage(true, false));
    const teacKernel = core.getKernel();
    expect(teacKernel).not.toBe(yamahaKernel);
    expect(yamahaKernel.isDisposed()).toBe(true);
    expect(yamahaKernel.getYamahaMt44System()).toBeNull();
    expect(teacKernel.getAllocatedDspResources().dedicatedSystem).toBeNull();
    expect(teacKernel.getAllocatedDspResources().teac144HeadStages).toBe(12);
    expect(teacKernel.getAllocatedDspResources().dolbyBDecoders).toBe(4);

    // Dispose final del WorkletProcessorCore libera el kernel activo
    core.handleMessage({ type: 'dispose' });
    expect(core.isDisposed()).toBe(true);
    expect(teacKernel.isDisposed()).toBe(true);

    engine.dispose();
  });

  it('4. AudioEngine.selectMachine libera el kernel previo y conserva grabaciones, parámetros y extensiones al alternar y regresar', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'yamaha-mt44', sampleRate: 48000 });
    engine.selectMachine('yamaha-mt44', { seedDemo: false });

    // Escribir audio distinguible en la pista 1 de Yamaha MT44 y modificar parámetros de sesión/extensión
    const sampleRate = engine.getSnapshot().session.sampleRate;
    const sampleCount = 2400;
    const tone = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      tone[i] = 0.35 * Math.sin((2 * Math.PI * 880 * i) / sampleRate);
    }
    engine.getTapeMedium().writeBlock(0, 0, tone, sampleCount);
    const curExt = engine.getYamahaMt44Extension();
    const curMm30 = (curExt.mm30 ?? {}) as {
      masterFader?: number;
      channels?: Array<Record<string, unknown>>;
    };
    const nextChannels = Array.isArray(curMm30.channels)
      ? curMm30.channels.map((ch, idx) =>
          idx === 0 ? { ...ch, fader: 0.83, pan: -0.45 } : ch
        )
      : undefined;
    engine.updateYamahaMt44Extension({
      ...curExt,
      mm30: {
        ...curMm30,
        masterFader: 0.61,
        ...(nextChannels ? { channels: nextChannels } : {}),
      },
    });

    // Forzar creación de kernel local en modo fallback para verificar su liberación al cambiar
    const ensureLocal = engine as unknown as {
      ensureLocalKernelSynced: (immediate?: boolean) => Tascam244DspKernel;
    };
    const yamahaKernel1 = ensureLocal.ensureLocalKernelSynced(true);
    expect(yamahaKernel1.getAllocatedDspResources().dedicatedSystem).toBe('yamaha-mt44');

    // Cambiar a Fostex X-15 (motor dedicado distinto)
    engine.selectMachine('fostex-x15');
    expect(yamahaKernel1.isDisposed()).toBe(true);
    const x15Kernel = ensureLocal.ensureLocalKernelSynced(true);
    expect(x15Kernel.getAllocatedDspResources().dedicatedSystem).toBe('fostex-x15');
    expect(x15Kernel.getYamahaMt44System()).toBeNull();
    engine.setMasterFader(0.42);

    // Cambiar a TASCAM 246 (ruta compartida con DBX + PermalloyHeadStage)
    engine.selectMachine('tascam-246');
    expect(x15Kernel.isDisposed()).toBe(true);
    const t246Kernel = ensureLocal.ensureLocalKernelSynced(true);
    expect(t246Kernel.getAllocatedDspResources().dedicatedSystem).toBeNull();
    expect(t246Kernel.getAllocatedDspResources().permalloyHeadStages).toBe(4);
    expect(t246Kernel.getAllocatedDspResources().dbxDecoders).toBe(4);
    engine.setMasterFader(0.55);

    // Regresar a Yamaha MT44: libera TASCAM 246 y reconstruye Yamaha MT44 con sesión y cinta intactas
    engine.selectMachine('yamaha-mt44');
    expect(t246Kernel.isDisposed()).toBe(true);

    const yamahaSession = engine.getSnapshot().session;
    const restoredMm30 = (engine.getYamahaMt44Extension().mm30 ?? {}) as {
      masterFader?: number;
      channels?: Array<{ fader?: number; pan?: number }>;
    };
    expect(yamahaSession.machineId).toBe('yamaha-mt44');
    expect(restoredMm30.masterFader).toBeCloseTo(0.61, 4);
    expect(yamahaSession.mixer.masterFader).toBeCloseTo(0.61, 4);
    expect(restoredMm30.channels?.[0]?.fader).toBeCloseTo(0.83, 4);
    expect(restoredMm30.channels?.[0]?.pan).toBeCloseTo(-0.45, 4);

    // Confirmar que TASCAM 246 también conserva su estado al volver a él
    engine.selectMachine('tascam-246');
    expect(engine.getSnapshot().session.mixer.masterFader).toBeCloseTo(0.55, 4);
    engine.selectMachine('yamaha-mt44');

    const readBack = new Float32Array(sampleCount);
    engine.getTapeMedium().readBlock(0, 0, readBack, sampleCount);
    let maxAbsDiff = 0;
    for (let i = 0; i < sampleCount; i++) {
      const diff = Math.abs(readBack[i] - tone[i]);
      if (diff > maxAbsDiff) maxAbsDiff = diff;
    }
    expect(maxAbsDiff).toBe(0);

    const yamahaKernel2 = ensureLocal.ensureLocalKernelSynced(true);
    expect(yamahaKernel2.getAllocatedDspResources().dedicatedSystem).toBe('yamaha-mt44');
    expect(yamahaKernel2.isDisposed()).toBe(false);

    // Verificar procesamiento completo tras regresar a Yamaha MT44 mediante mixdown offline
    const mix = engine.renderStereoMixdown('Grabador Estéreo Test', {
      includeEffectTails: false,
    });
    expect(mix.metrics.rmsDbfs).toBeGreaterThan(-60);

    engine.dispose();
    expect(yamahaKernel2.isDisposed()).toBe(true);
  });
});
