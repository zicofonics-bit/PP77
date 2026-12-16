import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { generateDemoFourTrackSession } from '../../audio/demoStems';
import {
  exportPortableCassettePackage,
  parsePortableCassettePackage,
} from '../../cassette/CassetteLibrary';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  deleteCassetteFromLibrary,
  exportPortableSessionPackage,
  getCassetteFromLibrary,
  parsePortableSessionPackage,
  saveCassetteToLibrary,
} from '../../session/SessionPersistence';

function createMockAudioContext(): AudioContext {
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  return {
    sampleRate: PROJECT_SAMPLE_RATE,
    currentTime: 0,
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
    createScriptProcessor: () => ({ ...makeNode(), onaudioprocess: null }),
  } as unknown as AudioContext;
}

function installInMemoryIndexedDbShim(): {
  stores: Map<string, Map<string, unknown>>;
  restore: () => void;
} {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const stores = new Map<string, Map<string, unknown>>();
  const keyPaths = new Map<string, string>();

  const extractKey = (storeName: string, value: unknown): string => {
    const kp = keyPaths.get(storeName) ?? 'id';
    const parts = kp.split('.');
    let cur: any = value;
    for (const p of parts) cur = cur?.[p];
    return String(cur ?? '');
  };

  const makeReq = () => ({
    result: undefined as unknown,
    error: null as unknown,
    onsuccess: null as ((ev: unknown) => void) | null,
    onerror: null as ((ev: unknown) => void) | null,
    onupgradeneeded: null as ((ev: unknown) => void) | null,
  });

  const dbObj: any = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      if (!stores.has(name)) stores.set(name, new Map());
      if (opts?.keyPath) keyPaths.set(name, opts.keyPath);
      return {};
    },
    transaction: () => {
      const tx: any = {
        oncomplete: null,
        onerror: null,
        error: null,
        objectStore: (name: string) => {
          if (!stores.has(name)) stores.set(name, new Map());
          const map = stores.get(name)!;
          return {
            put: (val: unknown) => {
              const r = makeReq();
              const k = extractKey(name, val);
              map.set(k, JSON.parse(JSON.stringify(val)));
              queueMicrotask(() => {
                r.result = k;
                r.onsuccess?.({ target: r });
                tx.oncomplete?.({ target: tx });
              });
              return r;
            },
            get: (key: string) => {
              const r = makeReq();
              const val = map.get(String(key));
              queueMicrotask(() => {
                r.result = val !== undefined ? JSON.parse(JSON.stringify(val)) : undefined;
                r.onsuccess?.({ target: r });
                tx.oncomplete?.({ target: tx });
              });
              return r;
            },
            getAll: () => {
              const r = makeReq();
              const vals = Array.from(map.values()).map((v) => JSON.parse(JSON.stringify(v)));
              queueMicrotask(() => {
                r.result = vals;
                r.onsuccess?.({ target: r });
                tx.oncomplete?.({ target: tx });
              });
              return r;
            },
            delete: (key: string) => {
              const r = makeReq();
              map.delete(String(key));
              queueMicrotask(() => {
                r.result = undefined;
                r.onsuccess?.({ target: r });
                tx.oncomplete?.({ target: tx });
              });
              return r;
            },
          };
        },
      };
      return tx;
    },
  };

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: {
      open: () => {
        const req = makeReq();
        queueMicrotask(() => {
          req.result = dbObj;
          req.onupgradeneeded?.({ target: req });
          req.onsuccess?.({ target: req });
        });
        return req;
      },
    },
  });

  return {
    stores,
    restore: () => {
      if (prevDescriptor) Object.defineProperty(globalThis, 'indexedDB', prevDescriptor);
      else delete (globalThis as Record<string, unknown>).indexedDB;
    },
  };
}

function measureBandPowerGoertzel(
  signal: Float32Array,
  startSample: number,
  lengthSamples: number,
  sampleRate: number,
  freqsHz: readonly number[]
): number {
  const n = Math.min(lengthSamples, signal.length - startSample);
  if (n <= 0) return 0;
  let total = 0;
  for (const f of freqsHz) {
    const omega = (2 * Math.PI * f) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let q1 = 0;
    let q2 = 0;
    for (let i = 0; i < n; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, n - 1)));
      const q0 = coeff * q1 - q2 + signal[startSample + i] * w;
      q2 = q1;
      q1 = q0;
    }
    const power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
    total += Math.max(0, power) / (n * n);
  }
  return total;
}

function calcRmsAndPeak(signal: Float32Array): { rms: number; peak: number } {
  let sq = 0;
  let peak = 0;
  for (let i = 0; i < signal.length; i++) {
    const v = signal[i];
    sq += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  return { rms: Math.sqrt(sq / Math.max(1, signal.length)), peak };
}

describe('CATSAM 246 — Cinta de Referencia Permanente (4 Pistas Independientes)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('1. Duración ~20s (~16.84s), sin clipping digital, comienzo/final controlados y 4 pistas físicas reales', () => {
    const stems = generateDemoFourTrackSession(PROJECT_SAMPLE_RATE);
    expect(stems).toHaveLength(4);

    const durationSec = stems[0].length / PROJECT_SAMPLE_RATE;
    expect(durationSec).toBeGreaterThan(15);
    expect(durationSec).toBeLessThan(25);

    for (let t = 0; t < 4; t++) {
      const s = stems[t];
      const { rms, peak } = calcRmsAndPeak(s);
      expect(peak).toBeLessThan(0.95);
      expect(rms).toBeGreaterThan(0.05);
      // Inicio y final controlados (cero en los extremos, sin salto abrupto)
      expect(Math.abs(s[0])).toBeLessThan(1e-6);
      expect(Math.abs(s[s.length - 1])).toBeLessThan(1e-6);
    }

    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    const recall = engine.recallPermanentReferenceCassette('tascam-246');
    expect(recall.ok).toBe(true);

    const snap = engine.getSnapshot();
    const tape = engine.getTapeMedium();
    expect(tape.trackCount).toBe(4);
    expect(snap.cassette.id).toBe('cas-ref-permanent-1982-tascam-246');
    expect(snap.cassette.isPermanentReference).toBe(true);
    expect(snap.cassette.originMachineId).toBe('tascam-246');
    expect(snap.cassette.recordedTrackCount).toBe(4);
    expect(snap.session.tracks).toHaveLength(4);
    expect(snap.session.mixer.channels).toHaveLength(6);
    expect(snap.cassette.history.entries.some((e) => e.description.includes('demoStems.ts'))).toBe(
      true
    );

    // Ch 5 y 6 siguen siendo entradas de línea externas y nunca pistas de cinta 5-6
    expect(snap.session.mixer.channels[4].inputSelect).toBe('off');
    expect(snap.session.mixer.channels[5].inputSelect).toBe('off');
    engine.updateChannel(4, { ...snap.session.mixer.channels[4], inputSelect: 'line' });
    expect(engine.getSnapshot().session.mixer.channels[4].inputSelect).toBe('line');
    expect(engine.getSnapshot().session.tracks).toHaveLength(4);

    engine.dispose();
  }, 30000);

  it('2. Identidad musical/acústica real de cada pista (Batería, Bajo, Rhodes, Sintetizador), aislamiento, paneo, mezcla simultánea y sincronización', () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-246');

    const soloTracks: Float32Array[] = [];
    for (let tr = 0; tr < 4; tr++) {
      for (let ch = 0; ch < 6; ch++) {
        const cur = engine.getSnapshot().session.mixer.channels[ch];
        engine.updateChannel(ch, {
          ...cur,
          inputSelect: ch < 4 ? 'tape' : 'off',
          fader: ch === tr ? 0.8 : 0,
          pan: 0,
          mute: ch !== tr,
          solo: false,
        });
      }
      engine.setMasterFader(0.85);
      const rendered = engine.renderStereoMixdown(`Solo Pista ${tr + 1}`, {
        includeEffectTails: false,
      });
      soloTracks.push(rendered.externalSupport.leftChannel);
    }

    const analyzeOffset = Math.floor(0.2 * PROJECT_SAMPLE_RATE); // tras rampa inicial del capstan
    const analyzeLen = Math.floor(4.0 * PROJECT_SAMPLE_RATE);

    const lowSubBassFreqs = [55, 73.4, 82.4, 98, 110, 130.8, 146.8, 164.8];
    const rhodesMidFreqs = [220, 261.6, 293.7, 329.6, 392, 440];
    const leadHighFreqs = [523.3, 587.3, 659.3, 784, 880, 1046.5, 1174.7, 1318.5, 1568];
    const cymbalHfFreqs = [3420, 4200, 5180, 6800];

    const bandPower = (sig: Float32Array, freqs: readonly number[]) =>
      measureBandPowerGoertzel(sig, analyzeOffset, analyzeLen, PROJECT_SAMPLE_RATE, freqs);

    // Pista 1 (Batería): carácter percusivo (crest factor alto > 4.2) y energía HF de platillos/caja > Bajo y Rhodes
    const drumSlice = soloTracks[0].subarray(analyzeOffset, analyzeOffset + analyzeLen);
    const drumStats = calcRmsAndPeak(drumSlice);
    const drumCrest = drumStats.peak / Math.max(1e-6, drumStats.rms);
    const drumHf = bandPower(soloTracks[0], cymbalHfFreqs);
    const bassHf = bandPower(soloTracks[1], cymbalHfFreqs);
    expect(drumCrest).toBeGreaterThan(4.2);
    expect(drumHf).toBeGreaterThan(bassHf * 20);

    // Pista 2 (Bajo): energía tonal grave dominante respecto a agudos y mucho menor centroide que Sintetizador
    const bassLow = bandPower(soloTracks[1], lowSubBassFreqs);
    const bassHigh = bandPower(soloTracks[1], leadHighFreqs);
    const bassCrest =
      calcRmsAndPeak(soloTracks[1].subarray(analyzeOffset, analyzeOffset + analyzeLen)).peak /
      Math.max(
        1e-6,
        calcRmsAndPeak(soloTracks[1].subarray(analyzeOffset, analyzeOffset + analyzeLen)).rms
      );
    expect(bassLow).toBeGreaterThan(bassHigh * 25);
    expect(bassCrest).toBeLessThan(drumCrest);

    // Pista 3 (Rhodes): acordes en rango medio con modulación de trémolo ~3.8 Hz
    const rhodesMid = bandPower(soloTracks[2], rhodesMidFreqs);
    expect(rhodesMid).toBeGreaterThan(bandPower(soloTracks[2], cymbalHfFreqs) * 20);
    // Verificar modulación periódica de envolvente (~131 ms por semiciclo de 3.8 Hz) en el primer acorde sostenido
    const envWindow = Math.floor(0.03 * PROJECT_SAMPLE_RATE);
    const rmsAt = (sec: number) => {
      const st = Math.floor(sec * PROJECT_SAMPLE_RATE);
      return calcRmsAndPeak(soloTracks[2].subarray(st, st + envWindow)).rms;
    };
    const rSamples = [0.28, 0.34, 0.41, 0.48, 0.55].map(rmsAt);
    expect(Math.max(...rSamples)).toBeGreaterThan(Math.min(...rSamples) * 1.12);

    // Pista 4 (Sintetizador): melodía lead aguda dominante sobre rango grave
    const synthHigh = bandPower(soloTracks[3], leadHighFreqs);
    const synthLow = bandPower(soloTracks[3], lowSubBassFreqs);
    expect(synthHigh).toBeGreaterThan(synthLow * 10);
    expect(synthHigh).toBeGreaterThan(bassHigh * 5);

    // Sincronización temporal: los 4 instrumentos arrancan coherentemente en el primer compás
    const findFirstOnsetSample = (sig: Float32Array, threshold: number) => {
      for (let i = 0; i < sig.length; i++) {
        if (Math.abs(sig[i]) >= threshold) return i;
      }
      return -1;
    };
    const onsetDrum = findFirstOnsetSample(soloTracks[0], 0.02);
    const onsetBass = findFirstOnsetSample(soloTracks[1], 0.02);
    const onsetRhodes = findFirstOnsetSample(soloTracks[2], 0.02);
    const onsetSynth = findFirstOnsetSample(soloTracks[3], 0.01); // entra en semicorchea 2 (~0.263s)
    expect(onsetDrum).toBeGreaterThanOrEqual(0);
    expect(onsetBass).toBeGreaterThanOrEqual(0);
    expect(onsetRhodes).toBeGreaterThanOrEqual(0);
    expect(onsetSynth).toBeGreaterThan(onsetDrum);
    // Compás 1 sincronizado (drum, bass, rhodes comienzan juntos dentro de 120 ms tras capstan)
    expect(Math.abs(onsetDrum - onsetBass)).toBeLessThan(0.12 * PROJECT_SAMPLE_RATE);
    expect(Math.abs(onsetDrum - onsetRhodes)).toBeLessThan(0.12 * PROJECT_SAMPLE_RATE);

    // Reproducción simultánea y pruebas de panoramización L/R sin clipping digital
    for (let ch = 0; ch < 4; ch++) {
      const cur = engine.getSnapshot().session.mixer.channels[ch];
      engine.updateChannel(ch, {
        ...cur,
        inputSelect: 'tape',
        fader: 0.72,
        pan: ch % 2 === 0 ? -0.85 : 0.85,
        mute: false,
        solo: false,
      });
    }
    engine.setMasterFader(0.8);
    const fullMix = engine.renderStereoMixdown('CATSAM 246 Mezcla Panned', {
      includeEffectTails: false,
    });
    const statsL = calcRmsAndPeak(fullMix.externalSupport.leftChannel);
    const statsR = calcRmsAndPeak(fullMix.externalSupport.rightChannel);
    expect(statsL.rms).toBeGreaterThan(0.03);
    expect(statsR.rms).toBeGreaterThan(0.03);
    expect(statsL.peak).toBeLessThan(0.95);
    expect(statsR.peak).toBeLessThan(0.95);

    // Diferencia real L vs R cuando pistas pares/impares están panoramizadas
    let lrDiffSq = 0;
    const nCmp = Math.min(96000, fullMix.externalSupport.leftChannel.length);
    for (let i = 0; i < nCmp; i++) {
      const d =
        fullMix.externalSupport.leftChannel[i] - fullMix.externalSupport.rightChannel[i];
      lrDiffSq += d * d;
    }
    expect(Math.sqrt(lrDiffSq / nCmp)).toBeGreaterThan(0.02);

    engine.dispose();
  }, 60000);

  it('3. Persistencia, recuperación tras cerrar/reabrir, exportación/importación de bundles, protección solo lectura y duplicación', async () => {
    const idb = installInMemoryIndexedDbShim();
    cleanups.push(idb.restore);

    const engine1 = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    await engine1.hydratePermanentReferenceFromLibrary();
    expect(engine1.recallPermanentReferenceCassette('tascam-246').ok).toBe(true);

    await new Promise((r) => setTimeout(r, 20));
    const persisted = await getCassetteFromLibrary('cas-ref-permanent-1982-tascam-246');
    expect(persisted).not.toBeNull();
    expect(persisted!.state.isPermanentReference).toBe(true);
    const savedTimestamp = persisted!.updatedAtMs;

    const refTape = engine1.getTapeMedium();
    const checkpoints = [1000, 48000, 240000, 600000];
    const baseline = [0, 1, 2, 3].map((tr) => checkpoints.map((idx) => refTape.readSample(tr, idx)));

    // Operaciones de transporte normales funcionan sin alterar muestras
    await engine1.play();
    engine1.seekToMeters(0.8);
    engine1.pause();
    engine1.fastForward();
    engine1.rewind();
    engine1.stop();

    // Protección total contra destrucción o mutación accidental
    expect(engine1.pressRecordReady(true).ok).toBe(false);
    expect((await engine1.startOrPunchInRecord(true)).ok).toBe(false);
    expect(engine1.bounceTracks([0, 1], 2).ok).toBe(false);
    expect(engine1.setCassetteWriteProtected(false).ok).toBe(false);
    engine1.setCassetteFormulation('tdk-d');
    expect(engine1.getSnapshot().cassette.formulationId).toBe('tdk-sa');
    expect(() => engine1.simulateStorageAging(10, 30, 70)).toThrow();
    expect(() =>
      engine1.addPhysicalDefectAtCurrentPosition({
        type: 'dropout-brief',
        severity: 0.4,
        lengthMeters: 0.05,
        affectedTracks: [1],
      })
    ).toThrow();
    expect(() =>
      engine1.importFloat32ToTrack(0, new Float32Array(4096), 48000, 'overwrite')
    ).toThrow();
    await expect(deleteCassetteFromLibrary('cas-ref-permanent-1982-tascam-246')).rejects.toThrow();
    await expect(
      saveCassetteToLibrary({
        ...persisted!,
        state: { ...persisted!.state, isPermanentReference: false },
      })
    ).rejects.toThrow();

    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(engine1.getTapeMedium().readSample(tr, checkpoints[k])).toBe(baseline[tr][k]);
      }
    }

    // Exportación e importación de bundle de cassette y paquete de sesión
    const exportedCassetteJson = exportPortableCassettePackage(
      engine1.getSnapshot().cassette,
      engine1.getTapeMedium(),
      PROJECT_SAMPLE_RATE
    );
    const exportedSessionJson = exportPortableSessionPackage(
      engine1.getSnapshot().session,
      engine1.getCassetteBundle()
    );

    engine1.dispose();

    // Simular reinicio completo / cierre y reapertura con nueva instancia
    const engine2 = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    const hydrated2 = await engine2.hydratePermanentReferenceFromLibrary();
    expect(hydrated2.updatedAtMs).toBe(savedTimestamp);
    expect(engine2.recallPermanentReferenceCassette('tascam-246').ok).toBe(true);
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(engine2.getTapeMedium().readSample(tr, checkpoints[k])).toBe(baseline[tr][k]);
      }
    }

    // Insertar cassette virgen y luego importar el bundle portable de referencia: mantiene protección y regiones
    engine2.insertNewBlankCassette({
      label: 'Virgen temporal',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    expect(engine2.getSnapshot().cassette.isPermanentReference).toBeFalsy();

    const importedCassette = parsePortableCassettePackage(exportedCassetteJson);
    const insImported = engine2.insertCassetteBundle(importedCassette);
    expect(insImported.ok).toBe(true);
    expect(engine2.getSnapshot().cassette.isPermanentReference).toBe(true);
    expect(engine2.getSnapshot().session.tracks.every((t) => t.recordings.length > 0)).toBe(true);
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(engine2.getTapeMedium().readSample(tr, checkpoints[k])).toBe(baseline[tr][k]);
      }
    }

    // Importar paquete de sesión portable conserva la referencia intacta
    const parsedSession = parsePortableSessionPackage(exportedSessionJson);
    engine2.loadFullSession(parsedSession.session, parsedSession.cassette);
    expect(engine2.getSnapshot().cassette.isPermanentReference).toBe(true);

    // Duplicación explícita crea soporte editable independiente sin tocar la referencia permanente
    const dup = engine2.duplicatePermanentReferenceToEditable('CATSAM 246 Copia Experimental');
    expect(dup.ok).toBe(true);
    expect(dup.bundle.state.isPermanentReference).toBe(false);
    expect(dup.bundle.state.shellState.writeProtected).toBe(false);
    expect(dup.bundle.state.shellState.label).toBe('CATSAM 246 Copia Experimental');
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(engine2.getTapeMedium().readSample(tr, checkpoints[k])).toBe(baseline[tr][k]);
      }
    }

    // Sobre la copia editable sí se permite grabar encima, cambiar formulación o envejecer
    engine2.setCassetteFormulation('maxell-udxl-ii');
    expect(engine2.getSnapshot().cassette.formulationId).toBe('maxell-udxl-ii');
    const ch0 = engine2.getSnapshot().session.mixer.channels[0];
    engine2.updateChannel(0, {
      ...ch0,
      inputSelect: 'mic-line',
      pgmAssign: [true, false, false, false],
      recArmed: true,
    });
    expect(engine2.pressRecordReady(true).ok).toBe(true);
    engine2.stop();
    expect(engine2.simulateStorageAging(1, 25, 50).printThroughEvents).toBeGreaterThanOrEqual(0);

    // La referencia permanente recuperada sigue 100% intacta
    expect(engine2.recallPermanentReferenceCassette('tascam-246').ok).toBe(true);
    expect(engine2.getSnapshot().cassette.formulationId).toBe('tdk-sa');
    for (let tr = 0; tr < 4; tr++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(engine2.getTapeMedium().readSample(tr, checkpoints[k])).toBe(baseline[tr][k]);
      }
    }

    // Otras máquinas mantienen su arquitectura independiente sin alteraciones
    for (const machineId of [
      'teac-144',
      'tascam-244',
      'fostex-250',
      'fostex-x15',
      'yamaha-mt44',
      'clarion-5500',
    ] as const) {
      const sw = engine2.selectMachine(machineId, { carryPermanentReference: false });
      expect(sw.ok).toBe(true);
      expect(engine2.getSnapshot().hardwareConfig.identity.machineId).toBe(machineId);
      expect(engine2.getSnapshot().session.machineId).toBe(machineId);
    }

    engine2.dispose();
  }, 60000);
});
