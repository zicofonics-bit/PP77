import { describe, expect, it, vi } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { listRegisteredMachines, resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createInitialSessionForMachine } from '../../session/Session';

function createConfiguredCore(
  machineId: MachineId,
  deviceSampleRate = 48000,
  projectSampleRate = 48000
) {
  const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
  const lengthMeters =
    hardwareConfig.cassette.defaultFormatSpec.physicalLengthMeters?.['C-60'] ?? 85.725;
  const outbound: unknown[] = [];
  const core = new WorkletProcessorCore(
    deviceSampleRate,
    (msg) => outbound.push(msg),
    lengthMeters,
    machineId,
    { projectSampleRate }
  );
  const session = createInitialSessionForMachine({
    id: `stop-idle-${machineId}`,
    cassetteId: `cas-stop-idle-${machineId}`,
    machineId,
    sampleRate: projectSampleRate === 44100 ? 44100 : 48000,
  });
  core.handleMessage({
    type: 'initState',
    machineId,
    sampleRate: projectSampleRate === 44100 ? 44100 : 48000,
    totalLengthMeters: lengthMeters,
    channels: session.mixer.channels,
    recordingMode: session.recordingMode,
    monitoringMode: session.monitoringMode,
    dbxEnabled: session.mixer.dbxGlobalEnabled,
    masterFader: session.mixer.masterFader,
    auxReturnGain: 0,
    auxLoopback: false,
    phonesLevel: 0.7,
    availablePhysicalInputs: 2,
    cassetteProfile: {
      formulationId: 'tdk-sa',
      biasOffset: 0.5,
      coercivityRetention: 1.0,
      defects: [],
    },
    transportSnapshot: session.transport,
    universalRouting: session.universalRouting,
    yamahaMt44Extension: session.machineExtensions?.['yamaha-mt44'],
    clarion5500Extension: session.machineExtensions?.['clarion-5500'],
    fostexX15Extension: session.machineExtensions?.['fostex-x15'],
    cutecMr402Extension: session.machineExtensions?.['cutec-mr402'],
  });
  return { core, session, hardwareConfig, outbound };
}

function makeSine(length: number, sr: number, freqHz: number, amp = 0.5): Float32Array {
  const buf = new Float32Array(length);
  const step = (2 * Math.PI * freqHz) / sr;
  for (let i = 0; i < length; i++) {
    buf[i] = amp * Math.sin(step * i);
  }
  return buf;
}

function rms(buf: Float32Array): number {
  if (buf.length === 0) return 0;
  let sq = 0;
  for (let i = 0; i < buf.length; i++) {
    sq += buf[i] * buf[i];
  }
  return Math.sqrt(sq / buf.length);
}

function estimateFreq(buf: Float32Array, sr: number): number {
  let crossings = 0;
  let first = -1;
  let last = -1;
  for (let i = 1; i < buf.length; i++) {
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

describe('OPTIMIZACIÓN 01 — Fast-path en STOP sin procesamiento DSP innecesario', () => {
  it('1. STOP sin señal: evita completamente kernel.processBlock() tras estabilizarse en las 8 máquinas y mantiene salidas silenciadas', () => {
    const machines = listRegisteredMachines().map((m) => m.machineId);
    const blockSize = 128;
    const inBus = Array.from({ length: 6 }, () => new Float32Array(blockSize));
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    for (const machineId of machines) {
      const { core } = createConfiguredCore(machineId);

      // Calentamiento inicial para estabilizar contadores y filtros de reposo (>= 512 muestras)
      for (let b = 0; b < 32; b++) {
        core.process(inBus, outL, outR, blockSize);
      }

      const spy = vi.spyOn(core.getKernel(), 'processBlock');
      outL.fill(0.123);
      outR.fill(-0.123);

      for (let b = 0; b < 200; b++) {
        core.process(inBus, outL, outR, blockSize);
        for (let i = 0; i < blockSize; i++) {
          expect(outL[i]).toBe(0);
          expect(outR[i]).toBe(0);
        }
      }

      expect(spy).not.toHaveBeenCalled();
      expect(core.getKernel().wasIdleFastPath()).toBe(true);
      spy.mockRestore();
    }
  });

  it('1b. STOP sin señal con pista armada: el preview de grabación no ejecuta encoders/cinta/cabezal salvo que haya señal real', () => {
    const sr = 48000;
    const { hardwareConfig } = resolveMachineHardwareConfig('tascam-244');
    const tape = new SparseTapeMedium(85.725, hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec, sr);
    const tr = new TransportEngine(85.725, hardwareConfig.transport);
    const kernel = new Tascam244DspKernel(sr, tape, tr, hardwareConfig);
    const session = createInitialSessionForMachine({
      id: 'preview-stop-test',
      cassetteId: 'cas-preview-stop',
      machineId: 'tascam-244',
      sampleRate: sr,
    });

    // Pista 1 armada con fader arriba, pero sin señal entrante en STOP
    kernel.setMasterFader(0.75, true);
    kernel.setChannelState(
      0,
      {
        ...session.mixer.channels[0],
        inputSelect: 'line',
        fader: 0.8,
        pan: -1,
        busLAssign: 1,
        recArmed: true,
      },
      true
    );

    const blockSize = 128;
    const zeros = Array.from({ length: 4 }, () => new Float32Array(blockSize));
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    const internalKernel = kernel as unknown as {
      previewDbxEncoders: [{ processSample: (x: number) => number }];
      previewTapeStages: [{ processRecordSample: (x: number) => number }];
      previewTascam244RecordHeads: [{ processRecordSample: (x: number) => number }];
    };
    const dbxSpy = vi.spyOn(internalKernel.previewDbxEncoders[0], 'processSample');
    const stageSpy = vi.spyOn(internalKernel.previewTapeStages[0], 'processRecordSample');
    const headSpy = vi.spyOn(internalKernel.previewTascam244RecordHeads[0], 'processRecordSample');

    // En STOP con silencio (incluso antes y después de los 512 frames), el preview de grabación no debe correr
    for (let b = 0; b < 16; b++) {
      kernel.processBlock({
        blockSize,
        inputs: zeros,
        outputs: [outL, outR],
      });
    }
    expect(dbxSpy).not.toHaveBeenCalled();
    expect(stageSpy).not.toHaveBeenCalled();
    expect(headSpy).not.toHaveBeenCalled();
    expect(kernel.wasIdleFastPath()).toBe(true);

    // Al entrar señal real en STOP con pista armada, el preview se activa inmediatamente y alimenta el vúmetro RECORD
    const toneBlock = makeSine(blockSize, sr, 440, 0.5);
    for (let b = 0; b < 16; b++) {
      kernel.processBlock({
        blockSize,
        inputs: [toneBlock, zeros[1], zeros[2], zeros[3]],
        outputs: [outL, outR],
      });
    }
    expect(dbxSpy).toHaveBeenCalled();
    expect(stageSpy).toHaveBeenCalled();
    expect(headSpy).toHaveBeenCalled();
    expect(kernel.getTelemetrySnapshot().channelMeters[0].record.vu).toBeGreaterThan(0.05);

    dbxSpy.mockRestore();
    stageSpy.mockRestore();
    headSpy.mockRestore();
  });

  it('2. STOP con entrada monitorizada: el audio sigue pasando y el kernel no entra en reposo mientras haya señal', () => {
    const sr = 48000;
    const { core, session } = createConfiguredCore('tascam-244', sr, sr);
    const blockSize = 128;
    const silentBus = Array.from({ length: 6 }, () => new Float32Array(blockSize));
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // Configurar entrada monitorizada en canal 1 mientras el transporte está en STOP
    core.handleMessage({
      type: 'monitoring',
      value: 'input',
    });
    core.handleMessage({
      type: 'channel',
      index: 0,
      params: {
        ...session.mixer.channels[0],
        inputSelect: 'line',
        fader: 0.75,
        pan: 0,
        busLAssign: 1,
        busRAssign: 2,
        monitorEnabled: true,
        monitorLevel: 0.8,
        monitorSource: 'channel',
      },
      immediate: true,
    });
    core.handleMessage({ type: 'masterFader', value: 0.75, immediate: true });
    core.handleMessage({ type: 'phonesLevel', value: 0.75, immediate: true });

    // Entrar primero en reposo sin señal
    for (let b = 0; b < 32; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    expect(core.getKernel().wasIdleFastPath()).toBe(true);

    // Inyectar señal en entrada 1 en STOP
    const spy = vi.spyOn(core.getKernel(), 'processBlock');
    const totalSamples = 4096;
    const sine = makeSine(totalSamples, sr, 440, 0.5);
    const collectedL = new Float32Array(totalSamples);
    let offset = 0;
    for (let b = 0; b < totalSamples / blockSize; b++) {
      const ch0 = sine.subarray(offset, offset + blockSize);
      core.process([ch0, silentBus[1], silentBus[2], silentBus[3]], outL, outR, blockSize);
      collectedL.set(outL, offset);
      offset += blockSize;
    }

    expect(spy).toHaveBeenCalledTimes(totalSamples / blockSize);
    expect(rms(collectedL.subarray(1024))).toBeGreaterThan(0.05);
    expect(estimateFreq(collectedL.subarray(1024), sr)).toBeCloseTo(440, -1);
    spy.mockRestore();
  });

  it('3. STOP con cola de reverb o delay: la cola termina íntegra antes de entrar en reposo', () => {
    const sr = 48000;
    const { core, session, hardwareConfig } = createConfiguredCore('tascam-246', sr, sr);
    const blockSize = 128;

    // Grabar un impulso/tono breve en pista 1
    const tape = core.getTape();
    const tone = makeSine(4800, sr, 440, 0.5);
    for (let i = 0; i < tone.length; i++) {
      tape.writeSample(0, i, tone[i]);
    }

    // Activar reverb de placas y delay en envíos FX 1/2
    const routing = createDefaultUniversalRoutingConfig(hardwareConfig.capabilities);
    const revSlot = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    revSlot.processorType = 'studio-plate-reverb';
    revSlot.bypassed = false;
    revSlot.params = { ...revSlot.params, decay: 0.75, mix: 1 };

    const delaySlot = routing.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
    delaySlot.processorType = 'boss-dd3';
    delaySlot.bypassed = false;
    delaySlot.params = { ...delaySlot.params, timeMs: 280, feedback: 0.45, level: 1 };

    for (const c of routing.connections) {
      if (c.destinationNodeId === 'fx-bus-1' || c.destinationNodeId === 'fx-bus-2') {
        c.enabled = true;
        c.params = { ...c.params, gain: 1.0 };
      }
    }
    for (const r of routing.returns) {
      if (r.id === 'return-1' || r.id === 'return-2') {
        r.volume = 0.85;
        r.mute = false;
      }
    }

    core.handleMessage({ type: 'monitoring', value: 'remix' });
    core.handleMessage({ type: 'universalRouting', config: routing, immediate: true });
    core.handleMessage({
      type: 'channel',
      index: 0,
      params: {
        ...session.mixer.channels[0],
        inputSelect: 'tape',
        fader: 0.8,
        auxGain: 0.8,
        auxMode: 'post',
        aux2Gain: 0.8,
        aux2Mode: 'post',
      },
      immediate: true,
    });
    core.handleMessage({ type: 'masterFader', value: 0.8, immediate: true });
    core.handleMessage({ type: 'auxReturn', value: 0.8, immediate: true });
    core.handleMessage({ type: 'phonesLevel', value: 0.8, immediate: true });

    const silentBus = Array.from({ length: 6 }, () => new Float32Array(blockSize));
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // Reproducir para excitar reverb y delay
    core.handleMessage({ type: 'play' });
    for (let b = 0; b < 60; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }

    // Pasar a STOP con entrada en silencio: la cola de reverb/delay debe seguir sonando
    core.handleMessage({ type: 'stop' });
    const spy = vi.spyOn(core.getKernel(), 'processBlock');

    let peakTailDuringDecay = 0;
    let callsDuringActiveTail = 0;
    for (let b = 0; b < 24; b++) {
      core.process(silentBus, outL, outR, blockSize);
      peakTailDuringDecay = Math.max(peakTailDuringDecay, rms(outL), rms(outR));
      callsDuringActiveTail = spy.mock.calls.length;
    }
    expect(peakTailDuringDecay).toBeGreaterThan(1e-3);
    expect(callsDuringActiveTail).toBe(24);
    expect(core.getKernel().wasIdleFastPath()).toBe(false);

    // Seguir avanzando en silencio hasta que la cola completa (decay + 5s idleGrace ~15.1s) y los medidores decaigan por completo
    for (let b = 0; b < 6000; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    expect(rms(outL)).toBe(0);
    expect(rms(outR)).toBe(0);

    // Ya estabilizado tras terminar la cola, debe entrar en fast-path y no invocar processBlock
    spy.mockClear();
    for (let b = 0; b < 100; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    expect(spy).not.toHaveBeenCalled();
    expect(core.getKernel().wasIdleFastPath()).toBe(true);
    spy.mockRestore();
  });

  it('4. PLAY: sale inmediatamente del reposo y reanuda el procesamiento completo sin pérdidas', () => {
    const sr = 48000;
    const { core, session } = createConfiguredCore('teac-144', sr, sr);
    const blockSize = 128;
    const silentBus = Array.from({ length: 4 }, () => new Float32Array(blockSize));
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // Escribir seno en pista 1
    const tape = core.getTape();
    const tone = makeSine(24000, sr, 500, 0.5);
    for (let i = 0; i < tone.length; i++) {
      tape.writeSample(0, i, tone[i]);
    }

    core.handleMessage({
      type: 'channel',
      index: 0,
      params: {
        ...session.mixer.channels[0],
        inputSelect: 'tape',
        fader: 0.75,
        pan: 0,
      },
      immediate: true,
    });
    core.handleMessage({ type: 'masterFader', value: 0.75, immediate: true });
    core.handleMessage({ type: 'phonesLevel', value: 0.75, immediate: true });

    // Entrar en fast-path en STOP
    for (let b = 0; b < 32; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    const spy = vi.spyOn(core.getKernel(), 'processBlock');
    core.process(silentBus, outL, outR, blockSize);
    expect(spy).not.toHaveBeenCalled();

    // Arrancar PLAY: debe despertar en el primer bloque y reproducir los 500 Hz
    core.handleMessage({ type: 'play' });
    const playAudio = new Float32Array(8192);
    for (let b = 0; b < 8192 / blockSize; b++) {
      core.process(silentBus, outL, outR, blockSize);
      playAudio.set(outL, b * blockSize);
    }
    expect(spy).toHaveBeenCalledTimes(8192 / blockSize);
    expect(core.getKernel().wasIdleFastPath()).toBe(false);
    expect(rms(playAudio.subarray(2048))).toBeGreaterThan(0.05);
    expect(estimateFreq(playAudio.subarray(2048), sr)).toBeCloseTo(500, -1);
    spy.mockRestore();
  });

  it('5. REC y monitorización: graban y monitorizan correctamente tras salir de STOP en reposo', () => {
    const sr = 48000;
    const { core, session } = createConfiguredCore('tascam-244', sr, sr);
    const blockSize = 128;
    const silentBus = Array.from({ length: 4 }, () => new Float32Array(blockSize));
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // Canal 1 con entrada LINE asignada al Bus 1 (pista 1) y monitor activo
    core.handleMessage({ type: 'recordingMode', value: 'sync' });
    core.handleMessage({ type: 'monitoring', value: 'remix' });
    core.handleMessage({
      type: 'channel',
      index: 0,
      params: {
        ...session.mixer.channels[0],
        inputSelect: 'line',
        fader: 0.8,
        pan: -1,
        busLAssign: 1,
        recArmed: true,
        monitorEnabled: true,
        monitorLevel: 0.8,
        monitorSource: 'channel',
      },
      immediate: true,
    });
    core.handleMessage({ type: 'masterFader', value: 0.75, immediate: true });
    core.handleMessage({ type: 'phonesLevel', value: 0.75, immediate: true });

    // Confirmar reposo previo en STOP
    for (let b = 0; b < 32; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    const spy = vi.spyOn(core.getKernel(), 'processBlock');
    core.process(silentBus, outL, outR, blockSize);
    expect(spy).not.toHaveBeenCalled();

    // Iniciar grabación e inyectar señal 660 Hz
    core.handleMessage({ type: 'record' });
    const recSamples = 16384;
    const recInput = makeSine(recSamples, sr, 660, 0.55);
    const monOut = new Float32Array(recSamples);
    for (let b = 0; b < recSamples / blockSize; b++) {
      const slice = recInput.subarray(b * blockSize, (b + 1) * blockSize);
      core.process([slice, silentBus[1], silentBus[2], silentBus[3]], outL, outR, blockSize);
      monOut.set(outL, b * blockSize);
    }

    expect(spy).toHaveBeenCalledTimes(recSamples / blockSize);
    expect(rms(monOut.subarray(2048))).toBeGreaterThan(0.05);
    expect(estimateFreq(monOut.subarray(2048), sr)).toBeCloseTo(660, -1);

    core.handleMessage({ type: 'stop' });
    for (let b = 0; b < 64; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }

    // Verificar que se escribió audio válido en cinta en pista 1
    const tapeRead = new Float32Array(4096);
    core.getTape().readBlock(0, 4096, tapeRead, 4096);
    expect(rms(tapeRead)).toBeGreaterThan(0.01);
    spy.mockRestore();
  });

  it('6. Continuidad de estado y sincronización al entrar y salir del reposo (incluyendo SRC 44.1 kHz -> 48 kHz)', () => {
    const deviceSr = 44100;
    const projectSr = 48000;
    const { core, session } = createConfiguredCore('fostex-250', deviceSr, projectSr);
    const blockSize = 128;
    const silentBus = Array.from({ length: 6 }, () => new Float32Array(blockSize));
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // Escribir 1.5 s de tono de 1000 Hz en cinta (a 48 kHz interno)
    const tape = core.getTape();
    const totalTapeSamples = 72000;
    const tone = makeSine(totalTapeSamples, projectSr, 1000, 0.45);
    for (let i = 0; i < totalTapeSamples; i++) {
      tape.writeSample(0, i, tone[i]);
    }

    core.handleMessage({
      type: 'channel',
      index: 0,
      params: {
        ...session.mixer.channels[0],
        inputSelect: 'tape',
        fader: 0.75,
        pan: 0,
        busAssignGroup: '1-2',
        monmixLevel: 0.8,
      },
      immediate: true,
    });
    core.handleMessage({ type: 'masterFader', value: 0.75, immediate: true });
    core.handleMessage({ type: 'phonesLevel', value: 0.75, immediate: true });

    // Estabilizar reposo en STOP a frecuencia no idéntica (44.1 kHz) y confirmar fast-path
    for (let b = 0; b < 48; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    const spy = vi.spyOn(core.getKernel(), 'processBlock');
    core.process(silentBus, outL, outR, blockSize);
    expect(spy).not.toHaveBeenCalled();

    // Primer tramo de PLAY -> STOP -> dormir -> segundo tramo de PLAY
    core.handleMessage({ type: 'play' });
    const firstPlayBuf = new Float32Array(12800);
    for (let b = 0; b < 100; b++) {
      core.process(silentBus, outL, outR, blockSize);
      firstPlayBuf.set(outL, b * blockSize);
    }
    expect(spy.mock.calls.length).toBe(100);
    expect(estimateFreq(firstPlayBuf.subarray(2048), deviceSr)).toBeCloseTo(1000, -1);

    core.handleMessage({ type: 'stop' });
    // Esperar a que decaigan transporte, filtros y medidores y entre en fast-path otra vez
    for (let b = 0; b < 2500; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    const posAfterFirstStop = core.getTransport().getPositionMeters();
    expect(posAfterFirstStop).toBeGreaterThan(0.01);
    expect(core.getKernel().wasIdleFastPath()).toBe(true);

    spy.mockClear();
    for (let b = 0; b < 64; b++) {
      core.process(silentBus, outL, outR, blockSize);
    }
    expect(spy).not.toHaveBeenCalled();
    // La posición de la cinta y zeroReference no derivan durante el reposo
    expect(core.getTransport().getPositionMeters()).toBe(posAfterFirstStop);

    // Reanudar PLAY tras el reposo: continúa exactamente desde la posición guardada y con afinación intacta
    core.handleMessage({ type: 'play' });
    const resumeBuf = new Float32Array(8192);
    for (let b = 0; b < 8192 / blockSize; b++) {
      core.process(silentBus, outL, outR, blockSize);
      resumeBuf.set(outL, b * blockSize);
    }
    expect(spy).toHaveBeenCalledTimes(8192 / blockSize);
    expect(core.getTransport().getPositionMeters()).toBeGreaterThan(posAfterFirstStop);
    expect(rms(resumeBuf.subarray(2048))).toBeGreaterThan(0.05);
    expect(estimateFreq(resumeBuf.subarray(2048), deviceSr)).toBeCloseTo(1000, -1);
    spy.mockRestore();
  });
});
