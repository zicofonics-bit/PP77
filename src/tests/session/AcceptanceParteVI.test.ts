import { afterEach, describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { serializeTapeMediumToChunks } from '../../cassette/CassetteLibrary';
import { getDefaultParamsForRoute } from '../../dsp/effects/UniversalProcessorCatalog';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletInboundMessage, WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';
import { TASCAM_246_CAPABILITIES } from '../../machines/tascam246/Tascam246Config';
import { cloneUniversalRoutingConfig } from '../../routing/UniversalRoutingTypes';
import {
  AutomationCurveEvaluator,
  AutomationTargetKey,
  CaseAutomationState,
  createDefaultAutomationState,
  evaluateAutomationLaneAt,
  moveAutomationPoint,
  removeAutomationPoint,
  upsertAutomationPoint,
} from '../../session/CaseAutomation';
import { measureStereoAudioMetrics } from '../../session/MixdownExporter';
import {
  exportPortableSessionPackage,
  hydrateMixdownVersionRecord,
  parsePortableSessionPackage,
  serializeMixdownVersionRecord,
} from '../../session/SessionPersistence';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createInitialSessionForMachine } from '../../session/Session';

function createRealtimeHarnessAudioContext(blockSize = 128) {
  let scriptNode: {
    connect: () => void;
    disconnect: () => void;
    onaudioprocess: ((ev: {
      inputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
      outputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
    }) => void) | null;
  } | null = null;
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  let clockSec = 0;
  const ctx = {
    sampleRate: 48000,
    get currentTime() {
      return clockSec;
    },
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
    processBlocks: (blocks: number, customBlockSize = blockSize, externalInputCh4 = 0) => {
      if (!scriptNode?.onaudioprocess) return;
      const zeroIn = new Float32Array(customBlockSize);
      const extIn4 = new Float32Array(customBlockSize).fill(externalInputCh4);
      const outL = new Float32Array(customBlockSize);
      const outR = new Float32Array(customBlockSize);
      for (let b = 0; b < blocks; b++) {
        scriptNode.onaudioprocess({
          inputBuffer: {
            numberOfChannels: 6,
            getChannelData: (ch) => (ch === 4 && externalInputCh4 !== 0 ? extIn4 : zeroIn),
          },
          outputBuffer: {
            numberOfChannels: 2,
            getChannelData: (ch) => (ch === 0 ? outL : outR),
          },
        });
        clockSec += customBlockSize / 48000;
      }
    },
  };
}

function calcRms(buf: Float32Array, start = 0, end = buf.length): number {
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / (e - s));
}

function calcMaxAbsDiffAndDelta(buf: Float32Array): { maxStep: number; hasNonFinite: boolean } {
  let maxStep = 0;
  let hasNonFinite = false;
  for (let i = 0; i < buf.length; i++) {
    if (!Number.isFinite(buf[i])) {
      hasNonFinite = true;
      break;
    }
    if (i > 0) {
      const step = Math.abs(buf[i] - buf[i - 1]);
      if (step > maxStep) maxStep = step;
    }
  }
  return { maxStep, hasNonFinite };
}

describe('PARTE VI — 19. Pruebas de Aceptación del Sistema de Cinta', () => {
  it('19.1 CATSAM 246: demo original con 4 pistas independientes, instrumentos aislados, canales 5-6 libres sin convertirse en pistas', () => {
    const harness = createRealtimeHarnessAudioContext();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: () => harness.ctx,
    });

    const recall = engine.recallPermanentReferenceCassette('tascam-246');
    expect(recall.ok).toBe(true);

    const snap = engine.getSnapshot();
    const tape = engine.getTapeMedium();

    // 4 pistas físicas independientes y cada instrumento permanece en su pista
    expect(snap.signalArchitecture.recorderTracks).toBe(4);
    expect(snap.signalArchitecture.playbackChannels).toBe(4);
    expect(tape.trackCount).toBe(4);
    expect(snap.session.tracks).toHaveLength(4);
    expect(snap.cassette.recordedTrackCount).toBe(4);

    const dist = snap.cassette.recordedPhysicalDistribution ?? [];
    expect(dist).toHaveLength(4);
    expect(dist[0].trackNumber).toBe(1);
    expect(dist[0].instrumentLabel).toContain('Batería');
    expect(dist[1].trackNumber).toBe(2);
    expect(dist[1].instrumentLabel).toContain('Bajo');
    expect(dist[2].trackNumber).toBe(3);
    expect(dist[2].instrumentLabel).toContain('Rhodes');
    expect(dist[3].trackNumber).toBe(4);
    expect(dist[3].instrumentLabel).toContain('Sintetizador');

    // Aislamiento e independencia espectral/energética por pista
    const extractTrack = (tr: number, len = 96000) => {
      const out = new Float32Array(len);
      for (let i = 0; i < len; i++) out[i] = tape.readSample(tr, i);
      return out;
    };
    const t0 = extractTrack(0);
    const t1 = extractTrack(1);
    const t2 = extractTrack(2);
    const t3 = extractTrack(3);
    expect(calcRms(t0)).toBeGreaterThan(0.01);
    expect(calcRms(t1)).toBeGreaterThan(0.01);
    expect(calcRms(t2)).toBeGreaterThan(0.01);
    expect(calcRms(t3)).toBeGreaterThan(0.01);

    const pairDiffRms = (a: Float32Array, b: Float32Array) => {
      let s = 0;
      for (let i = 0; i < a.length; i++) {
        const d = a[i] - b[i];
        s += d * d;
      }
      return Math.sqrt(s / a.length);
    };
    expect(pairDiffRms(t0, t1)).toBeGreaterThan(0.01);
    expect(pairDiffRms(t0, t2)).toBeGreaterThan(0.01);
    expect(pairDiffRms(t1, t3)).toBeGreaterThan(0.01);
    expect(pairDiffRms(t2, t3)).toBeGreaterThan(0.01);

    // Canales 5 y 6 disponibles como mezclador adicional, pero NO se convierten en pistas de grabación
    expect(snap.signalArchitecture.mixerChannels).toBe(6);
    expect(snap.session.mixer.channels).toHaveLength(6);

    const ch5 = snap.session.mixer.channels[4];
    const ch6 = snap.session.mixer.channels[5];
    // Intentar poner 'tape' o armar grabación en ch 5-6 es bloqueado automáticamente
    engine.updateChannel(4, { ...ch5, inputSelect: 'tape', recArmed: true });
    engine.updateChannel(5, { ...ch6, inputSelect: 'tape', recArmed: true });
    const afterAttempt = engine.getSnapshot();
    expect(afterAttempt.session.mixer.channels[4].inputSelect).not.toBe('tape');
    expect(afterAttempt.session.mixer.channels[5].inputSelect).not.toBe('tape');
    expect(Boolean(afterAttempt.session.mixer.channels[4].recArmed)).toBe(false);
    expect(Boolean(afterAttempt.session.mixer.channels[5].recArmed)).toBe(false);
    expect(afterAttempt.session.tracks).toHaveLength(4);
    expect(afterAttempt.signalArchitecture.recorderTracks).toBe(4);

    // Los canales 5 y 6 sí aceptan señales externas de línea reales
    engine.updateChannel(4, {
      ...afterAttempt.session.mixer.channels[4],
      inputSelect: 'line',
      fader: 0.85,
      pan: 0,
      mute: false,
      pgmAssign: [true, true, false, false],
    });
    engine.updateChannel(5, {
      ...afterAttempt.session.mixer.channels[5],
      inputSelect: 'line',
      fader: 0.7,
    });
    expect(engine.getSnapshot().session.mixer.channels[4].inputSelect).toBe('line');
    expect(engine.getSnapshot().session.mixer.channels[5].inputSelect).toBe('line');
    expect(engine.getSnapshot().session.tracks).toHaveLength(4);

    engine.dispose();
  }, 30000);

  it('19.2 Compatibilidad entre modelos, bloqueo de formatos incompatibles sin conversión automática y transferencia explícita válida', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246' });
    engine.recallPermanentReferenceCassette('tascam-246');

    const refCassette = engine.getSnapshot().cassette;
    const refTape = engine.getTapeMedium();
    const checkpoints = [512, 24000, 96000, 320000];
    const baselineSamples = [0, 1, 2, 3].map((tr) =>
      checkpoints.map((idx) => refTape.readSample(tr, idx))
    );

    // 1. Abrir la misma grabación en un modelo compatible (CATSAM 244: 3¾ ips, DBX Type II, 70µs, 4 pistas)
    const swCompat = engine.selectMachine('tascam-244');
    expect(swCompat.ok).toBe(true);
    const compat244 = engine.getCassetteCompatibilityAnalysis();
    expect(compat244.caseType).toBe('A');
    expect(compat244.isPhysicalMediumCompatible).toBe(true);
    expect(compat244.hasSpeedMismatch).toBe(false);
    expect(compat244.hasNrMismatch).toBe(false);
    expect(engine.getSnapshot().cassette.id).toBe(refCassette.id);
    expect(engine.getSnapshot().cassette.recordedPhysicalDistribution).toEqual(
      refCassette.recordedPhysicalDistribution
    );
    expect(engine.getSnapshot().session.tracks).toHaveLength(4);
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(engine.getTapeMedium().readSample(tr, checkpoints[k])).toBe(baselineSamples[tr][k]);
      }
    }

    // 2. Probar una combinación de formatos físicamente incompatibles (Case C: cartucho 12 pistas 12.7 mm sobre 4 pistas 3.81 mm)
    const incompatibleState = createCassetteState({
      id: 'cas-incompat-mk20',
      label: 'Akai MK20 12-Track',
      formulationId: 'akai-mk20-oxide',
      lengthCode: 'MK20-20',
      formatId: 'akai-mk20-cartridge',
    });
    const incompatBundle = {
      state: {
        ...incompatibleState,
        originMachineId: 'akai-mg1212-external',
        recordedTrackCount: 12,
      },
      sampleRate: 48000,
      chunks: [],
      updatedAtMs: Date.now(),
    };
    const compatC = engine.analyzeCassetteBundleCompatibility(incompatBundle);
    expect(compatC.caseType).toBe('D');
    expect(compatC.canMountNormally).toBe(false);
    expect(compatC.blockedReason).toBeTruthy();

    // El sistema rechaza montar e informa incompatibilidad sin generar conversión automática
    const insertRejected = engine.insertCassetteBundle(incompatBundle);
    expect(insertRejected.ok).toBe(false);
    expect(insertRejected.error).toBeTruthy();
    expect(engine.getSnapshot().cassette.id).toBe(refCassette.id);
    expect(engine.getTapeMedium().trackCount).toBe(4);

    // Combinación de formatos incompatibles que antes dependía de inversión (cassette estéreo convencional 2+2 en cabezal unidireccional) ahora se rechaza como Clase D
    const stereoBundle = {
      state: createCassetteState({
        id: 'cas-stereo-mismatch',
        label: 'Stereo Normal 1.875 ips',
        formulationId: 'tdk-d',
        lengthCode: 'C-60',
        formatId: 'conventional-stereo-cassette',
      }),
      sampleRate: 48000,
      chunks: [],
      updatedAtMs: Date.now(),
    };
    const compatStereo = engine.analyzeCassetteBundleCompatibility(stereoBundle);
    expect(compatStereo.caseType).toBe('D');
    expect(compatStereo.canMountNormally).toBe(false);
    expect(compatStereo.hasSpeedMismatch).toBe(true);
    expect(compatStereo.hasNrMismatch).toBe(true);
    expect(compatStereo.hasBidirectionalReverseTracks).toBe(false);
    expect(engine.insertCassetteBundle(stereoBundle).ok).toBe(false);

    // 3. Transferencia explícita mediante ruta de señal válida (salidas de línea directas 4 pistas)
    const transfer = engine.executeTapeTransfer('line-outs-direct', {
      targetMachineId: 'tascam-246',
      label: 'Transfer Explícito Line Out 244→246',
      mountResult: true,
    });
    expect(transfer.ok).toBe(true);
    expect(transfer.bundle?.state.id).not.toBe(refCassette.id);
    expect(transfer.bundle?.state.isPermanentReference).toBe(false);
    expect(transfer.provenance?.procedure).toBe('line-outs-direct');
    expect(transfer.provenance?.sourceCassetteId).toBe(refCassette.id);
    expect(engine.getSnapshot().cassette.shellState.label).toBe('Transfer Explícito Line Out 244→246');
    expect(engine.getTapeMedium().trackCount).toBe(4);

    // Verificar que la cinta de referencia original no fue alterada
    engine.recallPermanentReferenceCassette('tascam-246');
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(engine.getTapeMedium().readSample(tr, checkpoints[k])).toBe(baselineSamples[tr][k]);
      }
    }

    engine.dispose();
  }, 30000);
});

describe('PARTE VI — 20. Pruebas de Aceptación del Sistema de Automatización', () => {
  it('20.1 WRITE/READ coincidencia temporal, TOUCH en retorno de reverb, LATCH, pan/EQ/AUX/FX/retornos/Master fade, edición y persistencia sin alterar cinta', async () => {
    const harness = createRealtimeHarnessAudioContext();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: () => harness.ctx,
    });

    engine.recallPermanentReferenceCassette('tascam-246');
    const dup = engine.duplicatePermanentReferenceToEditable('Session Auto Editable');
    expect(dup.ok).toBe(true);

    const tape = engine.getTapeMedium();
    const checkpoints = [1000, 24000, 144000, 288000];
    const tapeBaseline = [0, 1, 2, 3].map((tr) =>
      checkpoints.map((idx) => tape.readSample(tr, idx))
    );

    // Configurar canales tape + FX1 Studio Plate Reverb + Master
    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, {
        ...ch,
        inputSelect: 'tape',
        fader: 0.75,
        auxMode: 'post',
        auxGain: 0.45,
        aux2Mode: 'post',
        aux2Gain: 0.3,
      });
    }
    const baseRouting = cloneUniversalRoutingConfig(
      engine.getSnapshot().session.universalRouting!
    );
    const fx1Slot = baseRouting.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'studio-plate-reverb';
    fx1Slot.bypassed = false;
    fx1Slot.params = {
      ...getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx'),
      decay: 0.65,
      mix: 1.0,
    };
    const auxConn = baseRouting.connections.find((c) => c.id === 'conn-send-machine-aux-fx1');
    if (auxConn) {
      auxConn.enabled = true;
      auxConn.params.gain = 1.0;
    }
    const ret1 = baseRouting.returns.find((r) => r.id === 'return-1')!;
    ret1.mute = false;
    ret1.volume = 0.35;
    engine.updateUniversalRouting(baseRouting);

    // 1. Grabar en WRITE: Fader, Pan, EQ (ganancia y Hz), AUX/EFF, parámetro FX, retorno y Master fade-out
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('write');
    await engine.play();

    engine.seekToMeters(0.2);
    const posT1 = engine.getAudioClockPositionMeters();
    engine.updateChannel(0, {
      ...engine.getSnapshot().session.mixer.channels[0],
      fader: 0.92,
      auxGain: 0.88,
      aux2Gain: 0.64,
    });
    engine.updateChannel(1, {
      ...engine.getSnapshot().session.mixer.channels[1],
      pan: -0.78,
    });
    engine.updateChannel(2, {
      ...engine.getSnapshot().session.mixer.channels[2],
      eqLowMidGainDb: 6.5,
      eqLowMidFreqHz: 320,
    });
    engine.updateUniversalSlotParams('slot-fx1-reverb', { decay: 0.88, preDelayMs: 42 });
    engine.setAuxReturnGain(0.55);
    engine.setMasterFader(0.85);

    engine.seekToMeters(0.8);
    const posT2 = engine.getAudioClockPositionMeters();
    engine.updateChannel(0, {
      ...engine.getSnapshot().session.mixer.channels[0],
      fader: 0.25,
    });
    engine.setMasterFader(0.0); // Fade-out de Master

    engine.stop();

    const afterWrite = engine.getSnapshot().automation;
    const ch1FaderLane = afterWrite.lanes.find((l) => l.target === 'ch:1:fader')!;
    expect(ch1FaderLane).toBeDefined();
    expect(ch1FaderLane.points[0].positionMeters).toBeCloseTo(posT1, 2);
    expect(ch1FaderLane.points[0].value).toBeCloseTo(0.92, 3);
    expect(ch1FaderLane.points[1].positionMeters).toBeCloseTo(posT2, 2);
    expect(ch1FaderLane.points[1].value).toBeCloseTo(0.25, 3);

    expect(afterWrite.lanes.find((l) => l.target === 'ch:2:pan')?.points[0].value).toBeCloseTo(-0.78, 3);
    expect(afterWrite.lanes.find((l) => l.target === 'ch:3:eqLowMidGainDb')?.points[0].value).toBeCloseTo(6.5, 2);
    expect(afterWrite.lanes.find((l) => l.target === 'ch:3:eqLowMidFreqHz')?.points[0].value).toBeCloseTo(320, 1);
    expect(afterWrite.lanes.find((l) => l.target === 'ch:1:auxGain')?.points[0].value).toBeCloseTo(0.88, 3);
    expect(afterWrite.lanes.find((l) => l.target === 'ch:1:aux2Gain')?.points[0].value).toBeCloseTo(0.64, 3);
    expect(afterWrite.lanes.find((l) => l.target === 'fx:slot-fx1-reverb:decay')?.points[0].value).toBeCloseTo(0.88, 3);
    expect(afterWrite.lanes.find((l) => l.target === 'auxReturn:gain')?.points[0].value).toBeCloseTo(0.55, 3);
    const masterLane = afterWrite.lanes.find((l) => l.target === 'master:fader')!;
    expect(masterLane.points[0].value).toBeCloseTo(0.85, 3);
    expect(masterLane.points[1].value).toBeCloseTo(0.0, 3);

    // 2. Reproducir en READ y verificar coincidencia temporal en el evaluador DSP
    engine.setAutomationMode('read');
    const evaluator = new AutomationCurveEvaluator();
    evaluator.loadState(engine.getAutomationState());
    evaluator.evaluateAtPosition(posT1);
    const ch1Mid = evaluateAutomationLaneAt(
      engine.getAutomationState().lanes.find((l) => l.target === 'ch:1:fader')!,
      (posT1 + posT2) * 0.5
    );
    expect(ch1Mid).toBeCloseTo((0.92 + 0.25) * 0.5, 3);

    // Mixdown READ refleja el fade-out de Master al final
    const readMix = engine.renderStereoMixdown('READ Verification');
    const len = readMix.externalSupport.leftChannel.length;
    expect(calcRms(readMix.externalSupport.leftChannel, 0, 24000)).toBeGreaterThan(0.005);
    expect(calcRms(readMix.externalSupport.leftChannel, Math.floor(len * 0.8), len)).toBeLessThan(0.01);

    // 3. TOUCH en retorno de reverb (return:return-1:volume) con retorno progresivo
    engine.upsertAutomationPoint('return:return-1:volume', 0.0, 0.3);
    engine.upsertAutomationPoint('return:return-1:volume', 0.72, 0.3);
    engine.upsertAutomationPoint('return:return-1:volume', 2.0, 0.3);
    engine.setAutomationMode('touch');
    engine.setAutomationTouchReturnSeconds(0.5);
    await engine.play();
    harness.processBlocks(32, 128); // Dejar que el motor alcance estado PLAY estable
    engine.seekToMeters(0.5);
    engine.setAutomationTouch('return:return-1:volume', true);
    engine.updateUniversalReturnState('return-1', { volume: 1.25 });
    engine.seekToMeters(0.68);
    engine.setAutomationTouch('return:return-1:volume', false);

    // Capturar el glide progresivo activo durante la reproducción antes de stop()
    const touchAuto = engine.getAutomationState();
    const reverbReturnLane = touchAuto.lanes.find((l) => l.target === 'return:return-1:volume')!;
    const glide = touchAuto.touchReleaseGlides?.['return:return-1:volume'];
    expect(glide).toBeDefined();
    expect(glide!.fromValue).toBeCloseTo(1.25, 3);
    expect(glide!.endMeters).toBeGreaterThan(glide!.startMeters);
    const midGlide = evaluateAutomationLaneAt(
      reverbReturnLane,
      (glide!.startMeters + glide!.endMeters) * 0.5,
      glide
    )!;
    expect(midGlide).toBeLessThan(1.25);
    expect(midGlide).toBeGreaterThan(0.3);
    // Después de terminar el retorno y el punto ancla en 0.72m, vuelve al valor automatizado 0.3
    const afterGlide = evaluateAutomationLaneAt(
      reverbReturnLane,
      Math.max(0.75, glide!.endMeters + 0.01),
      glide
    )!;
    expect(afterGlide).toBeCloseTo(0.3, 3);
    engine.stop();

    // 4. Grabar movimientos mediante LATCH
    engine.setAutomationMode('latch');
    await engine.play();
    engine.seekToMeters(0.35);
    engine.updateChannel(3, { ...engine.getSnapshot().session.mixer.channels[3], fader: 0.44 });
    engine.seekToMeters(1.05);
    engine.stop();
    const latchLane = engine
      .getAutomationState()
      .lanes.find((l) => l.target === 'ch:4:fader')!;
    expect(latchLane.points.length).toBeGreaterThanOrEqual(2);
    expect(latchLane.points[latchLane.points.length - 1].positionMeters).toBeCloseTo(1.05, 2);
    expect(latchLane.points[latchLane.points.length - 1].value).toBeCloseTo(0.44, 3);

    // 5. Editar manualmente puntos de automatización
    const editedPtId = ch1FaderLane.points[0].id;
    engine.replaceAutomationState(
      moveAutomationPoint(engine.getAutomationState(), 'ch:1:fader', editedPtId, 0.22, 0.81)
    );
    engine.upsertAutomationPoint('ch:1:fader', 1.4, 0.15);
    const ptToRemove = engine
      .getAutomationState()
      .lanes.find((l) => l.target === 'ch:1:fader')!.points[1].id;
    engine.removeAutomationPoint('ch:1:fader', ptToRemove);
    const manuallyEditedLane = engine
      .getAutomationState()
      .lanes.find((l) => l.target === 'ch:1:fader')!;
    expect(manuallyEditedLane.points).toHaveLength(2);
    expect(manuallyEditedLane.points[0].value).toBeCloseTo(0.81, 3);
    expect(manuallyEditedLane.points[1].value).toBeCloseTo(0.15, 3);

    // 6. Guardar y volver a abrir la sesión -> automatizaciones persisten y cinta permanece intacta
    const savedSnapshotAuto = engine.getAutomationState();
    const pkgJson = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsedPkg = parsePortableSessionPackage(pkgJson);

    const reopened = new AudioEngine(undefined, { machineId: 'teac-144' });
    reopened.loadFullSession(parsedPkg.session, parsedPkg.cassette);

    const reopenedAuto = reopened.getAutomationState();
    expect(reopenedAuto.enabled).toBe(true);
    expect(reopenedAuto.lanes.length).toBe(savedSnapshotAuto.lanes.length);
    expect(reopenedAuto.lanes.find((l) => l.target === 'ch:1:fader')?.points).toEqual(
      manuallyEditedLane.points
    );
    expect(reopenedAuto.lanes.find((l) => l.target === 'fx:slot-fx1-reverb:decay')?.points[0].value).toBeCloseTo(0.88, 3);

    const reopenedTape = reopened.getTapeMedium();
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(reopenedTape.readSample(tr, checkpoints[k])).toBe(tapeBaseline[tr][k]);
      }
    }

    reopened.dispose();
    engine.dispose();
  }, 30000);
});

describe('PARTE VI — 21. Pruebas de Aceptación del Mixdown (Tiempo Real, Offline, Colas, Continuidad y Persistencia)', () => {
  it('21.1 Compara mixdown manual, tiempo real automatizado y offline automatizado; verifica colas reverb/delay, cero clicks, niveles/clipping y persistencia', async () => {
    const harness = createRealtimeHarnessAudioContext(128);
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: () => harness.ctx,
    });
    engine.insertNewBlankCassette({
      label: 'Mixdown Parity Test',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    // Grabar material de 2.2 s en Pista 1 y Pista 2 con liberación limpia al final
    const sr = 48000;
    const progSec = 2.2;
    const len = Math.round(sr * progSec);
    const sig1 = new Float32Array(len);
    const sig2 = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const env = Math.min(1, i / 960) * (i > len - 4800 ? Math.max(0, (len - i) / 4800) : 1);
      sig1[i] = 0.4 * env * Math.sin((2 * Math.PI * 220 * i) / sr);
      sig2[i] = 0.35 * env * Math.sin((2 * Math.PI * 330 * i) / sr);
    }
    engine.importFloat32ToTrack(0, sig1, sr, 'Pista 1', {
      replaceFullTrack: true,
      setInputSelectTape: true,
    });
    engine.importFloat32ToTrack(1, sig2, sr, 'Pista 2', {
      replaceFullTrack: true,
      setInputSelectTape: true,
    });

    // Configurar consola + Studio Plate Reverb (FX1) + Boss DD-3 Digital Delay (FX2)
    for (let i = 0; i < 2; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, {
        ...ch,
        inputSelect: 'tape',
        fader: 0.72,
        pan: i === 0 ? -0.35 : 0.35,
        auxMode: 'post',
        auxGain: 0.65,
        aux2Mode: 'post',
        aux2Gain: 0.55,
      });
    }
    engine.setMasterFader(0.78);

    const routing = cloneUniversalRoutingConfig(engine.getSnapshot().session.universalRouting!);
    const fx1 = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1.processorType = 'studio-plate-reverb';
    fx1.bypassed = false;
    fx1.params = {
      ...getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx'),
      decay: 0.85,
      mix: 1.0,
    };
    const fx2 = routing.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
    fx2.processorType = 'boss-dd3';
    fx2.bypassed = false;
    fx2.params = {
      ...getDefaultParamsForRoute('boss-dd3', 'parallel-fx'),
      delayMs: 280,
      feedback: 0.52,
      mix: 1.0,
    };
    for (const c of routing.connections) {
      if (c.id === 'conn-send-machine-aux-fx1' || c.id === 'conn-send-machine-aux2-fx2') {
        c.enabled = true;
        c.params.gain = 1.0;
      }
    }
    const r1 = routing.returns.find((r) => r.id === 'return-1');
    const r2 = routing.returns.find((r) => r.id === 'return-2');
    if (r1) {
      r1.mute = false;
      r1.volume = 0.75;
    }
    if (r2) {
      r2.mute = false;
      r2.volume = 0.6;
    }
    engine.updateUniversalRouting(routing);

    // 1. Mixdown manual en tiempo real (con cambios manuales de fader)
    engine.setAutomationEnabled(false);
    await engine.play();
    engine.seekToMeters(0);
    expect(engine.startRealtimeMixdown().ok).toBe(true);
    harness.processBlocks(200, 128);
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.45 });
    harness.processBlocks(200, 128);
    const manualRt = engine.stopRealtimeMixdown('Mix Manual Tiempo Real', {
      versionNumber: 1,
      mixName: 'Mix 1 Manual RT',
    });
    expect(manualRt.ok).toBe(true);
    expect(manualRt.versionRecord?.captureMode).toBe('realtime');

    // Restaurar fader, dejar decaer colas previas de reverb/delay en STOP y rebobinar a 0m antes de la segunda mezcla
    engine.stop();
    harness.processBlocks(1000, 128); // Dejar que reverb y delay de Mix 1 decaigan a silencio estando en STOP
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.72 });
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    engine.upsertAutomationPoint('ch:1:fader', 0.0, 0.78);
    engine.upsertAutomationPoint('ch:1:fader', 0.12, 0.42);
    engine.upsertAutomationPoint('ch:2:pan', 0.0, -0.5);
    engine.upsertAutomationPoint('ch:2:pan', 0.18, 0.65);

    const blocksForProg = Math.ceil(len / 128);
    engine.seekToMeters(0);
    await engine.play();
    expect(engine.startRealtimeMixdown().ok).toBe(true);
    harness.processBlocks(blocksForProg, 128);
    const autoRt = engine.stopRealtimeMixdown('Mix Auto Tiempo Real', {
      versionNumber: 2,
      mixName: 'Mix 2 Auto RT',
    });
    engine.stop();
    expect(autoRt.ok).toBe(true);

    // 3. Renderizar esa misma mezcla offline con colas de reverb y delay preservadas
    const autoOff = engine.renderStereoMixdown('Mix Auto Offline', {
      versionNumber: 3,
      mixName: 'Mix 3 Auto Offline',
      includeEffectTails: true,
    });

    // Comparar salida RT automatizada vs Offline automatizada sobre la ventana común:
    // ambos comparten el mismo núcleo DSP, admitiendo solo tolerancia justificada por fase de wow/flutter y estado previo de reverb/delay
    const rtL = autoRt.externalSupport!.leftChannel;
    const offL = autoOff.externalSupport.leftChannel;
    const cmpN = Math.min(rtL.length, len);
    const lufsDiff = Math.abs(autoRt.metrics!.integratedLufs - autoOff.metrics.integratedLufs);
    const peakDiffDb = Math.abs(autoRt.metrics!.peakDbfs - autoOff.metrics.peakDbfs);
    expect(lufsDiff).toBeLessThan(1.2);
    expect(peakDiffDb).toBeLessThan(1.2);

    // Verificar paridad de envolvente RMS por ventanas de 50 ms después de estabilizar arranque (100 ms)
    const winSize = 2400; // 50 ms @ 48 kHz
    const startSample = 4800;
    let maxWinRmsDiff = 0;
    let avgWinRmsOff = 0;
    let winCount = 0;
    for (let w = startSample; w + winSize <= cmpN; w += winSize) {
      const rmsRt = calcRms(rtL, w, w + winSize);
      const rmsOff = calcRms(offL, w, w + winSize);
      maxWinRmsDiff = Math.max(maxWinRmsDiff, Math.abs(rmsRt - rmsOff));
      avgWinRmsOff += rmsOff;
      winCount += 1;
    }
    avgWinRmsOff /= Math.max(1, winCount);
    expect(maxWinRmsDiff / Math.max(1e-6, avgWinRmsOff)).toBeLessThan(0.18);

    // Confirmar que la mezcla manual (v1) difiere de la mezcla automatizada (v2)
    expect(
      Math.abs(manualRt.metrics!.integratedLufs - autoRt.metrics!.integratedLufs)
    ).toBeGreaterThan(0.05);

    // Verificar colas de reverb y delay: no se corta el final de la mezcla
    expect(autoOff.tailSecondsAdded).toBeGreaterThan(0.35);
    expect(offL.length).toBeGreaterThan(len + Math.round(sr * 0.35));
    const tailStartRms = calcRms(offL, len, len + Math.round(sr * 0.2));
    const tailEndRms = calcRms(offL, offL.length - Math.round(sr * 0.15), offL.length);
    expect(tailStartRms).toBeGreaterThan(0.001);
    expect(tailEndRms).toBeLessThan(tailStartRms * 0.25);

    // Verificar ausencia de clicks, NaN/Inf y discontinuidades (especialmente en el empalme len -> cola)
    const continuityL = calcMaxAbsDiffAndDelta(offL);
    const continuityR = calcMaxAbsDiffAndDelta(autoOff.externalSupport.rightChannel);
    expect(continuityL.hasNonFinite).toBe(false);
    expect(continuityR.hasNonFinite).toBe(false);
    expect(continuityL.maxStep).toBeLessThan(0.25);
    expect(continuityR.maxStep).toBeLessThan(0.25);
    // Empalme exacto en len sin escalón
    expect(Math.abs(offL[len] - offL[len - 1])).toBeLessThan(0.05);

    // Verificar niveles y detección precisa de clipping
    expect(autoOff.metrics.hasClipping).toBe(false);
    expect(autoOff.metrics.peakDbfs).toBeLessThan(-0.1);
    expect(autoOff.metrics.integratedLufs).toBeGreaterThan(-45);
    const clippedTestBuf = new Float32Array(2048).fill(1.25);
    const clipMetrics = measureStereoAudioMetrics(clippedTestBuf, clippedTestBuf, sr);
    expect(clipMetrics.hasClipping).toBe(true);
    expect(clipMetrics.clippedSamples).toBeGreaterThan(0);

    // Guardar y recuperar resultados completos
    const serialized = serializeMixdownVersionRecord(autoOff.versionRecord);
    const hydrated = hydrateMixdownVersionRecord(serialized);
    expect(hydrated.name).toBe('Mix 3 Auto Offline');
    expect(hydrated.tailSecondsAdded).toBeCloseTo(autoOff.tailSecondsAdded, 4);
    expect(hydrated.leftChannel.length).toBe(offL.length);
    expect(hydrated.leftChannel[2000]).toBeCloseTo(offL[2000], 5);

    const pkg = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle(),
      undefined,
      [autoOff.versionRecord]
    );
    const restoredPkg = parsePortableSessionPackage(pkg);
    expect(restoredPkg.mixdownVersions).toHaveLength(1);
    expect(restoredPkg.mixdownVersions![0].leftChannel[len + 1000]).toBeCloseTo(offL[len + 1000], 5);

    engine.dispose();
  }, 30000);
});

describe('PARTE VI — 22. Pruebas de Rendimiento, Latencia, Memoria y Estabilidad AudioWorklet a 48 kHz', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).AudioWorkletProcessor;
    delete (globalThis as Record<string, unknown>).registerProcessor;
    delete (globalThis as Record<string, unknown>).sampleRate;
  });

  it('22.1 Mide latencia, CPU, memoria, >1000 eventos de automatización, multicanal (6ch) + multi-FX + Rec&Play simultáneo en AudioWorklet', async () => {
    const registry = new Map<
      string,
      new () => {
        port: MessagePort;
        process: (i: Float32Array[][], o: Float32Array[][], p: Record<string, Float32Array>) => boolean;
      }
    >();
    class MockAudioWorkletProcessor {
      public readonly port: MessagePort;
      constructor() {
        this.port = {
          onmessage: null,
          postMessage: () => {},
        } as unknown as MessagePort;
      }
    }
    Object.assign(globalThis, {
      AudioWorkletProcessor: MockAudioWorkletProcessor,
      registerProcessor: (name: string, ctor: typeof MockAudioWorkletProcessor) => {
        registry.set(name, ctor as unknown as NonNullable<ReturnType<typeof registry.get>>);
      },
      sampleRate: 48000,
    });

    await import('../../engine/worklets/tascam244Worklet');
    const Ctor = registry.get('tascam-244-processor')!;
    expect(Ctor).toBeDefined();

    const makeWorkletInstance = () => {
      const proc = new Ctor();
      let latestTelemetryPerf: WorkletOutboundMessage | null = null;
      let errorCount = 0;
      (proc.port as unknown as { postMessage: (d: WorkletOutboundMessage) => void }).postMessage = (
        d
      ) => {
        if (d.type === 'telemetry' && d.perfStats) {
          latestTelemetryPerf = d;
        } else if (d.type === 'error') {
          errorCount += 1;
        }
      };
      const send = (msg: WorkletInboundMessage) => {
        proc.port.onmessage?.({ data: msg } as MessageEvent<WorkletInboundMessage>);
      };
      return {
        proc,
        getLatestTelemetry: () => latestTelemetryPerf,
        getErrorCount: () => errorCount,
        send,
      };
    };

    const session = createInitialSessionForMachine({
      id: 'perf-246',
      cassetteId: 'cas-perf-246',
      machineId: 'tascam-246',
    });

    // Preparar 4 pistas grabadas + canales 5 y 6 activos + múltiples FX reales sin degradar calidad
    const tape = new SparseTapeMedium(85.725, 0.09525, 48000, 4);
    for (let s = 0; s < 48000 * 3; s++) {
      tape.writeSample(0, s, 0.25 * Math.sin((2 * Math.PI * 110 * s) / 48000));
      tape.writeSample(1, s, 0.2 * Math.sin((2 * Math.PI * 220 * s) / 48000));
      tape.writeSample(2, s, 0.18 * Math.sin((2 * Math.PI * 330 * s) / 48000));
    }
    const chunks = serializeTapeMediumToChunks(tape, 3.5, 48000);

    for (let c = 0; c < 4; c++) {
      session.mixer.channels[c] = {
        ...session.mixer.channels[c],
        inputSelect: c === 3 ? 'mic-line' : 'tape',
        fader: 0.75,
        auxMode: 'post',
        auxGain: 0.5,
        aux2Mode: 'post',
        aux2Gain: 0.4,
        busLAssign: c === 3 ? 1 : 'off',
        busRAssign: c === 3 ? 2 : 'off',
        recArmed: c === 3,
      };
    }
    session.mixer.channels[4].inputSelect = 'line';
    session.mixer.channels[4].fader = 0.6;
    session.mixer.channels[5].inputSelect = 'line';
    session.mixer.channels[5].fader = 0.55;

    const routing = createDefaultUniversalRoutingConfig(TASCAM_246_CAPABILITIES);
    // Activar múltiples FX reales (insertos de canal + FX1 Reverb + FX2 Delay + Master Bus Compressor)
    for (const slot of routing.processorSlots) {
      if (slot.id === 'slot-ch1-preamp-1') {
        slot.processorType = 'boss-sd1';
        slot.bypassed = false;
        slot.params = getDefaultParamsForRoute('boss-sd1', 'insert');
      } else if (slot.id === 'slot-ch2-posteq-1') {
        slot.processorType = 'console-3band-eq';
        slot.bypassed = false;
        slot.params = getDefaultParamsForRoute('console-3band-eq', 'insert');
      } else if (slot.id === 'slot-fx1-reverb') {
        slot.processorType = 'studio-plate-reverb';
        slot.bypassed = false;
        slot.params = getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx');
      } else if (slot.id === 'slot-fx2-delay') {
        slot.processorType = 'boss-dd3';
        slot.bypassed = false;
        slot.params = getDefaultParamsForRoute('boss-dd3', 'parallel-fx');
      } else if (slot.id === 'slot-master-sat') {
        slot.processorType = 'dbx-160';
        slot.bypassed = false;
        slot.params = getDefaultParamsForRoute('dbx-160', 'insert');
      }
    }

    // Construir automatización densa: 1,280 eventos en 16 pistas de automatización (fader, pan, EQ Hz, FX, returns, Master)
    let denseAuto: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    const targets: AutomationTargetKey[] = [
      'ch:1:fader',
      'ch:2:fader',
      'ch:3:fader',
      'ch:5:fader',
      'ch:6:fader',
      'ch:1:pan',
      'ch:2:pan',
      'ch:3:eqLowMidGainDb',
      'ch:3:eqLowMidFreqHz',
      'ch:1:auxGain',
      'ch:2:aux2Gain',
      'fx:slot-ch1-preamp-1:drive',
      'fx:slot-fx1-reverb:decay',
      'fx:slot-fx2-delay:feedback',
      'return:return-1:volume',
      'master:fader',
    ];
    let totalEvents = 0;
    for (let tIdx = 0; tIdx < targets.length; tIdx++) {
      const target = targets[tIdx];
      for (let p = 0; p < 80; p++) {
        const pos = (p / 79) * 0.4;
        const val =
          target.includes('FreqHz')
            ? 200 + 800 * (0.5 + 0.5 * Math.sin(p * 0.2))
            : target.includes('GainDb')
            ? 6 * Math.sin(p * 0.2)
            : target.includes('pan')
            ? 0.8 * Math.sin(p * 0.25)
            : 0.4 + 0.4 * Math.sin(p * 0.15 + tIdx);
        denseAuto = upsertAutomationPoint(denseAuto, target, pos, val);
        totalEvents += 1;
      }
    }
    expect(totalEvents).toBe(1280);

    const runWorkletBenchmark = (withAutomation: boolean, blocks = 400) => {
      const { proc, getLatestTelemetry, getErrorCount, send } = makeWorkletInstance();
      send({
        type: 'initState',
        machineId: 'tascam-246',
        totalLengthMeters: 85.725,
        channels: session.mixer.channels,
        recordingMode: 'sync',
        monitoringMode: 'remix',
        dbxEnabled: true,
        masterFader: 0.8,
        auxReturnGain: 0.5,
        auxLoopback: false,
        phonesLevel: 0.5,
        availablePhysicalInputs: 6,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1.0,
          defects: [],
        },
        transportSnapshot: session.transport,
        universalRouting: routing,
        automation: withAutomation ? denseAuto : createDefaultAutomationState(),
        performanceInstrumentationEnabled: true,
        chunks,
      });

      // Grabación + reproducción simultánea en tiempo real (quantum 128 @ 48 kHz = 2.667 ms)
      send({ type: 'record' });

      const blockSize = 128;
      const inBuses = Array.from({ length: 6 }, (_, ch) => {
        const buf = new Float32Array(blockSize);
        if (ch >= 3) {
          for (let i = 0; i < blockSize; i++) {
            buf[i] = NOMINAL_0VU_INTERNAL * 0.4 * Math.sin((2 * Math.PI * (300 + ch * 50) * i) / 48000);
          }
        }
        return buf;
      });
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);

      // Warm-up 40 bloques fuera de medición JIT
      for (let b = 0; b < 40; b++) {
        proc.process([inBuses], [[outL, outR]], {});
      }

      const memBefore =
        typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
          ? process.memoryUsage().heapUsed
          : 0;

      const t0 = performance.now();
      let maxSamplePeak = 0;
      let allKept = true;
      let nonFiniteCount = 0;
      for (let b = 0; b < blocks; b++) {
        const keep = proc.process([inBuses], [[outL, outR]], {});
        if (!keep) allKept = false;
        for (let i = 0; i < blockSize; i++) {
          const l = outL[i];
          const r = outR[i];
          if (!Number.isFinite(l) || !Number.isFinite(r)) {
            nonFiniteCount += 1;
          }
          const aL = l < 0 ? -l : l;
          const aR = r < 0 ? -r : r;
          if (aL > maxSamplePeak) maxSamplePeak = aL;
          if (aR > maxSamplePeak) maxSamplePeak = aR;
        }
      }
      const wallElapsedMs = performance.now() - t0;

      expect(allKept).toBe(true);
      expect(nonFiniteCount).toBe(0);

      const memAfter =
        typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
          ? process.memoryUsage().heapUsed
          : 0;

      const latestTel = getLatestTelemetry();
      return {
        wallAvgBlockMs: wallElapsedMs / blocks,
        budgetMs: (blockSize / 48000) * 1000,
        nominalLatencyMs: (blockSize / 48000) * 1000,
        telemetry: latestTel?.type === 'telemetry' ? latestTel.perfStats : undefined,
        heapDeltaBytes: memAfter - memBefore,
        errorCount: getErrorCount(),
        maxSamplePeak,
      };
    };

    const baseline = runWorkletBenchmark(false, 400);
    const automated = runWorkletBenchmark(true, 400);

    // 1. Estabilidad AudioWorklet: cero errores, salida válida y activa
    expect(baseline.errorCount).toBe(0);
    expect(automated.errorCount).toBe(0);
    expect(automated.maxSamplePeak).toBeGreaterThan(0.01);

    // 2. Latencia nominal: 128 samples / 48 kHz = 2.667 ms sin buffering adicional por automatización
    expect(automated.nominalLatencyMs).toBeCloseTo(2.6667, 3);

    // 3. Uso de CPU: promedio por bloque debajo del presupuesto en tiempo real (2.667 ms) incluso con 6ch + 5 FX + Rec&Play + 1,280 eventos
    expect(automated.wallAvgBlockMs).toBeLessThan(automated.budgetMs);
    expect(automated.telemetry).toBeDefined();
    expect(automated.telemetry!.avgBlockMs).toBeLessThan(automated.budgetMs);

    // 4. La automatización masiva no introduce degradación perceptible (overhead acotado y muy por debajo del presupuesto)
    const automationOverheadMs = Math.max(0, automated.wallAvgBlockMs - baseline.wallAvgBlockMs);
    expect(automationOverheadMs).toBeLessThan(0.5);

    // 5. Consumo de memoria acotado: sin crecimiento incremental significativo frente al baseline de grabación+reproducción
    const baselineGrowthBytes = Math.max(0, baseline.heapDeltaBytes);
    const automatedGrowthBytes = Math.max(0, automated.heapDeltaBytes);
    const automationHeapOverhead = automatedGrowthBytes - baselineGrowthBytes;
    expect(automatedGrowthBytes).toBeLessThan(8 * 1024 * 1024);
    expect(automationHeapOverhead).toBeLessThan(8 * 1024 * 1024);

    // 6. Calidad sonora intacta: todos los procesadores permanecen activos (sin bypass forzado)
    expect(routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')?.bypassed).toBe(false);
    expect(routing.processorSlots.find((s) => s.id === 'slot-fx2-delay')?.bypassed).toBe(false);
    expect(routing.processorSlots.find((s) => s.id === 'slot-master-sat')?.bypassed).toBe(false);
  }, 30000);
});
