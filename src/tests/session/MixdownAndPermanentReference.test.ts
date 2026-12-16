import { describe, expect, it } from 'vitest';
import { AudioEngine } from '../../engine/AudioEngine';

function createRealtimeHarnessAudioContext() {
  let scriptNode: {
    connect: () => void;
    disconnect: () => void;
    onaudioprocess: ((ev: {
      inputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
      outputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
    }) => void) | null;
  } | null = null;
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  const ctx = {
    sampleRate: 48000,
    state: 'running' as AudioContextState,
    destination: makeNode(),
    resume: async () => {},
    close: async () => {},
    createChannelMerger: () => ({ ...makeNode(), channelInterpretation: 'discrete' }),
    createGain: () => ({
      ...makeNode(),
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    }),
    createScriptProcessor: () => {
      scriptNode = { ...makeNode(), onaudioprocess: null };
      return scriptNode;
    },
  } as unknown as AudioContext;
  return {
    ctx,
    processBlocks: (blocks: number, blockSize = 1024) => {
      if (!scriptNode?.onaudioprocess) return;
      const zeroIn = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      for (let b = 0; b < blocks; b++) {
        scriptNode.onaudioprocess({
          inputBuffer: {
            numberOfChannels: 6,
            getChannelData: () => zeroIn,
          },
          outputBuffer: {
            numberOfChannels: 2,
            getChannelData: (ch) => (ch === 0 ? outL : outR),
          },
        });
      }
    },
  };
}

describe('Mixdown (Tiempo Real y Offline) + Grabación de Referencia Multitrack Permanente (~20s)', () => {
  it('recallPermanentReferenceCassette monta el demo ~20s y bloquea toda escritura, borrado o mutación física hasta duplicar', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const recall = engine.recallPermanentReferenceCassette('tascam-244');
    expect(recall.ok).toBe(true);

    const snap = engine.getSnapshot();
    expect(snap.cassette.isPermanentReference).toBe(true);
    expect(snap.session.tracks[0].recordings.length).toBeGreaterThan(0);

    // Bloqueo de grabación / ready / punch / defectos / envejecimiento
    const readyRes = engine.pressRecordReady(true);
    expect(readyRes.ok).toBe(false);
    const recRes = await engine.startOrPunchInRecord(true);
    expect(recRes.ok).toBe(false);
    expect(() => engine.simulateStorageAging(10, 30, 70)).toThrow();
    expect(() =>
      engine.addPhysicalDefectAtCurrentPosition({
        type: 'dropout-brief',
        severity: 0.5,
        lengthMeters: 0.1,
        affectedTracks: [1],
      })
    ).toThrow();

    // Duplicación no destructiva desbloquea edición sobre una copia nueva
    const dup = engine.duplicatePermanentReferenceToEditable('Demo 1982 Copia Editable');
    expect(dup.ok).toBe(true);
    expect(dup.bundle.state.isPermanentReference).toBe(false);
    expect(dup.bundle.state.shellState.label).toBe('Demo 1982 Copia Editable');
    expect(dup.bundle.state.transferHistory?.length).toBeGreaterThan(0);

    const agingOk = engine.simulateStorageAging(5, 25, 50);
    expect(agingOk.printThroughEvents).toBeGreaterThanOrEqual(0);
    engine.dispose();
  }, 30000);

  it('protege también la referencia permanente contra grabación desde extensiones dedicadas (Yamaha MT44 y Clarion 5500)', () => {
    const mt = new AudioEngine(undefined, { machineId: 'yamaha-mt44' });
    mt.recallPermanentReferenceCassette('yamaha-mt44');
    mt.updateYamahaMt44Extension((ext) => ({
      ...ext,
      mt44: {
        ...ext.mt44,
        tracks: ext.mt44.tracks.map((tr) => ({ ...tr, mode: 'rec' as const })) as typeof ext.mt44.tracks,
      },
    }));
    expect(mt.getYamahaMt44Extension().mt44.tracks.every((t) => t.mode !== 'rec')).toBe(true);
    mt.dispose();

    const clarion = new AudioEngine(undefined, { machineId: 'clarion-5500' });
    clarion.recallPermanentReferenceCassette('clarion-5500');
    clarion.updateClarion5500Extension((ext) => ({
      ...ext,
      xd5500: {
        ...ext.xd5500,
        punchInArmed: true,
        channels: ext.xd5500.channels.map((ch) => ({ ...ch, mode: 'rec' as const })) as typeof ext.xd5500.channels,
      },
      interconnect: {
        ...ext.interconnect,
        xaMasterOutToXdRecord: true,
      },
    }));
    expect(clarion.getClarion5500Extension().xd5500.punchInArmed).toBe(false);
    expect(clarion.getClarion5500Extension().xd5500.channels.every((c) => c.mode !== 'rec')).toBe(true);
    expect(clarion.getClarion5500Extension().interconnect.xaMasterOutToXdRecord).toBe(false);
    clarion.dispose();
  }, 30000);

  it('renderStereoMixdown aplica fielmente las curvas de C.A.S.E. Automation System y soporta captura en tiempo real', async () => {
    const harness = createRealtimeHarnessAudioContext();
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: () => harness.ctx,
    });
    engine.recallPermanentReferenceCassette('teac-144');

    // Configurar faders activos para los 4 canales
    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.75 });
    }
    engine.setMasterFader(0.8);

    // 1. Mixdown offline con automatización apagada
    engine.setAutomationEnabled(false);
    const baseMix = engine.renderStereoMixdown('Ref Offline');
    expect(baseMix.wavBlob.size).toBeGreaterThan(1000);
    expect(baseMix.externalSupport.durationSeconds).toBeGreaterThan(10);

    // 2. Activar automatización silenciando los 4 canales a lo largo de la cinta
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    for (let chNum = 1; chNum <= 4; chNum++) {
      engine.upsertAutomationPoint(`ch:${chNum}:fader`, 0, 0);
      engine.upsertAutomationPoint(`ch:${chNum}:fader`, 5, 0);
    }
    const mutedMix = engine.renderStereoMixdown('Ref Muted Auto');
    const calcRms = (arr: Float32Array) => {
      let sum = 0;
      for (let i = 0; i < arr.length; i++) sum += arr[i] * arr[i];
      return Math.sqrt(sum / Math.max(1, arr.length));
    };
    expect(calcRms(baseMix.externalSupport.leftChannel)).toBeGreaterThan(0.01);
    expect(calcRms(mutedMix.externalSupport.leftChannel)).toBeLessThan(
      calcRms(baseMix.externalSupport.leftChannel) * 0.15
    );

    // 3. Captura de mixdown en tiempo real: stop vacío informa error, y con bloques de reproducción genera WAV fiel
    engine.setAutomationEnabled(false);
    const rtEmpty = engine.startRealtimeMixdown();
    expect(rtEmpty.ok).toBe(true);
    const rtStopEmpty = engine.stopRealtimeMixdown();
    expect(rtStopEmpty.ok).toBe(false);
    expect(rtStopEmpty.error).toBeTruthy();

    await engine.play();
    engine.seekToMeters(0.2);
    expect(engine.startRealtimeMixdown().ok).toBe(true);
    harness.processBlocks(12, 1024);
    expect(engine.getRealtimeMixdownStatus().sampleCount).toBe(12 * 1024);
    const rtDone = engine.stopRealtimeMixdown('Ref Tiempo Real');
    expect(rtDone.ok).toBe(true);
    expect(rtDone.wavBlob?.size).toBeGreaterThan(1000);
    expect(rtDone.externalSupport?.leftChannel.length).toBe(12 * 1024);
    expect(calcRms(rtDone.externalSupport!.leftChannel)).toBeGreaterThan(0.005);

    engine.stop();
    engine.dispose();
  }, 30000);

  it('genera por defecto la cinta de referencia permanente desde CATSAM 246 con 4 pistas discretas, metadatos completos y separación 6×4', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    // Incluso invocada desde TEAC 144, la referencia canónica por defecto proviene de CATSAM 246
    const recall = engine.recallPermanentReferenceCassette();
    expect(recall.ok).toBe(true);

    const casOn144 = engine.getSnapshot().cassette;
    expect(casOn144.isPermanentReference).toBe(true);
    expect(casOn144.originMachineId).toBe('tascam-246');
    expect(casOn144.referenceMaterialId).toBe('case-ref-1982-catsam246-4track');
    expect(casOn144.format).toBe('tascam-244-special-4-track');
    expect(casOn144.recordedSpeedIps).toBe(3.75);
    expect(casOn144.recordedOrientation).toBe('unidirectional-forward');
    expect(casOn144.recordedNrSystem).toBe('dbx-type-ii');
    expect(casOn144.recordedEqMicroseconds).toBe(70);
    expect(casOn144.recordedFormulationId).toBe('tdk-sa');
    expect(casOn144.recordedBiasTrim).toBeCloseTo(0.5, 4);
    expect(casOn144.recordedTrackCount).toBe(4);
    expect(casOn144.recordedPhysicalDistribution?.length).toBe(4);
    expect(casOn144.recordedPhysicalDistribution?.[0].instrumentLabel).toContain('Batería');
    expect(casOn144.recordedPhysicalDistribution?.[1].instrumentLabel).toContain('Bajo');
    expect(casOn144.recordedPhysicalDistribution?.[2].instrumentLabel).toContain('Rhodes');
    expect(casOn144.recordedPhysicalDistribution?.[3].instrumentLabel).toContain('Sintetizador');

    // Cambiar a CATSAM 246: verificar 4 pistas grabadas, 4 playback y Ch 5-6 libres sin convertirse en pistas 5-6
    const sw = engine.selectMachine('tascam-246');
    expect(sw.ok).toBe(true);
    const snap246 = engine.getSnapshot();
    expect(snap246.signalArchitecture.mixerChannels).toBe(6);
    expect(snap246.signalArchitecture.recorderTracks).toBe(4);
    expect(snap246.signalArchitecture.playbackChannels).toBe(4);
    expect(snap246.session.tracks.length).toBe(4);
    expect(snap246.session.tracks.every((t) => t.recordings.length > 0)).toBe(true);
    expect(snap246.session.mixer.channels.length).toBe(6);
    expect(snap246.session.mixer.channels[4].inputSelect).toBe('off');
    expect(snap246.session.mixer.channels[5].inputSelect).toBe('off');
    expect(Boolean(snap246.session.mixer.channels[4].recArmed)).toBe(false);
    expect(Boolean(snap246.session.mixer.channels[5].recArmed)).toBe(false);
    // Los canales 5-6 aceptan señales externas de línea y no pueden actuar como retorno de cinta ni pistas 5-6
    engine.updateChannel(4, { ...snap246.session.mixer.channels[4], inputSelect: 'tape' });
    expect(engine.getSnapshot().session.mixer.channels[4].inputSelect).not.toBe('tape');
    engine.updateChannel(4, { ...snap246.session.mixer.channels[4], inputSelect: 'line' });
    expect(engine.getSnapshot().session.mixer.channels[4].inputSelect).toBe('line');
    expect(engine.getSnapshot().session.tracks.length).toBe(4);

    // Las 4 pistas físicas tienen contenido musical independiente (~16.84 s @ 48 kHz)
    const tape = engine.getTapeMedium();
    expect(tape.trackCount).toBe(4);
    const rmsDiff = (a: number, b: number) => {
      let sum = 0;
      const n = 96000;
      for (let i = 0; i < n; i++) {
        const d = tape.readSample(a, i) - tape.readSample(b, i);
        sum += d * d;
      }
      return Math.sqrt(sum / n);
    };
    expect(rmsDiff(0, 1)).toBeGreaterThan(0.001);
    expect(rmsDiff(2, 3)).toBeGreaterThan(0.001);
    expect(rmsDiff(0, 2)).toBeGreaterThan(0.001);

    engine.dispose();
  }, 30000);

  it('persiste la cinta de referencia independientemente de la máquina sin regrabar ni recalibrar al cambiar de modelo', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246' });
    engine.recallPermanentReferenceCassette();

    const refCasInitial = engine.getSnapshot().cassette;
    const refTapeInitial = engine.getTapeMedium();
    // Tomar muestras representativas de las 4 pistas antes de cambiar de máquina
    const sampleCheckpoints = [12000, 48000, 192000, 480000];
    const baselineSamples = [0, 1, 2, 3].map((tr) =>
      sampleCheckpoints.map((idx) => refTapeInitial.readSample(tr, idx))
    );

    // Configurar faders para comparar salida real de reproducción en cada máquina
    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.75 });
    }
    engine.setMasterFader(0.8);
    const mix246 = engine.renderStereoMixdown('246 Directo');

    // Cambiar a Fostex X-15 (1-7/8 ips, Dolby B, 2 canales de consola): cinta NO se altera, diferencia ocurre al reproducir
    engine.selectMachine('fostex-x15');
    const casOnX15 = engine.getSnapshot().cassette;
    const tapeOnX15 = engine.getTapeMedium();
    const compatOnX15 = engine.getCassetteCompatibilityAnalysis();

    expect(tapeOnX15).toBe(refTapeInitial);
    expect(casOnX15.id).toBe(refCasInitial.id);
    expect(casOnX15.originMachineId).toBe('tascam-246');
    expect(casOnX15.recordedSpeedIps).toBe(3.75);
    expect(casOnX15.recordedNrSystem).toBe('dbx-type-ii');
    expect(casOnX15.durationMinutes).toBeCloseTo(refCasInitial.durationMinutes, 5);
    expect(compatOnX15.caseType).toBe('B');
    expect(compatOnX15.playbackRateMultiplier).toBeCloseTo(0.5, 3);

    // Verificar muestras bit-a-bit idénticas en la cinta física
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < sampleCheckpoints.length; k++) {
        expect(tapeOnX15.readSample(tr, sampleCheckpoints[k])).toBe(baselineSamples[tr][k]);
      }
    }

    // Reproducción en Fostex X-15 produce audio distinto al de CATSAM 246 sin modificar el soporte
    const mixX15 = engine.renderStereoMixdown('Fostex X15 Lectura');
    let diffEnergy = 0;
    const nCmp = Math.min(mix246.externalSupport.leftChannel.length, mixX15.externalSupport.leftChannel.length, 48000);
    for (let i = 0; i < nCmp; i++) {
      const d = mix246.externalSupport.leftChannel[i] - mixX15.externalSupport.leftChannel[i];
      diffEnergy += d * d;
    }
    expect(Math.sqrt(diffEnergy / nCmp)).toBeGreaterThan(0.005);

    // Seguir cambiando a Yamaha MT44 -> Clarion 5500 -> CATSAM 246: la cinta sigue intacta
    engine.selectMachine('yamaha-mt44');
    expect(engine.getTapeMedium()).toBe(refTapeInitial);
    expect(engine.getSnapshot().cassette.originMachineId).toBe('tascam-246');

    engine.selectMachine('clarion-5500');
    expect(engine.getTapeMedium()).toBe(refTapeInitial);
    expect(engine.getSnapshot().cassette.recordedSpeedIps).toBe(3.75);

    engine.selectMachine('tascam-246');
    expect(engine.getTapeMedium()).toBe(refTapeInitial);
    expect(engine.getSnapshot().cassette.id).toBe(refCasInitial.id);

    engine.dispose();
  }, 30000);
});
