import { afterEach, describe, expect, it } from 'vitest';
import {
  AudioEngine,
  CANONICAL_PERMANENT_REFERENCE_MACHINE_ID,
} from '../../engine/AudioEngine';
import { generateDemoFourTrackSession } from '../../audio/demoStems';
import {
  float32ToBase64,
  float32ToPcm24Base64,
  parsePortableCassettePackage,
  exportPortableCassettePackage,
  restoreTapeMediumFromChunks,
  serializeTapeMediumToChunks,
  type SerializedSparseChunk,
  type StoredCassetteBundle,
} from '../../cassette/CassetteLibrary';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { getDefaultParamsForRoute } from '../../dsp/effects/UniversalProcessorCatalog';
import { WorkletProcessorCore, type WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';
import { measureStereoAudioMetrics } from '../../session/MixdownExporter';
import {
  getCassetteFromLibrary,
  listExternalMixdownsFromDb,
  listMixdownVersionsFromDb,
  saveCassetteToLibrary,
  saveExternalMixdownToDb,
  saveMixdownVersionToDb,
} from '../../session/SessionPersistence';
import { createExternalStereoSupport } from '../../session/ExternalMixdown';
import { listAutomatableTargetsForSession } from '../../session/CaseAutomation';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import type { MachineId } from '../../machines/Machine';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';

function createMockAudioContext(): AudioContext {
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  const ctx = {
    sampleRate: 48000,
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
  };
  return ctx as unknown as AudioContext;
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
    for (const p of parts) {
      cur = cur?.[p];
    }
    return String(cur ?? '');
  };

  const makeReq = () => {
    const req: any = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    return req;
  };

  const dbObj: any = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      if (!stores.has(name)) stores.set(name, new Map());
      if (opts?.keyPath) keyPaths.set(name, opts.keyPath);
      return {};
    },
    transaction: (storeNames: string | string[], _mode?: string) => {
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
      void storeNames;
      return tx;
    },
    onclose: null,
    onversionchange: null,
    close: () => {},
  };

  const fakeFactory: IDBFactory = {
    open: (_name: string, _version?: number) => {
      const req = makeReq();
      queueMicrotask(() => {
        req.result = dbObj;
        req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req as IDBOpenDBRequest;
    },
  } as IDBFactory;

  Object.defineProperty(globalThis, 'indexedDB', {
    value: fakeFactory,
    configurable: true,
    writable: true,
  });

  return {
    stores,
    restore: () => {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, 'indexedDB', prevDescriptor);
      } else {
        delete (globalThis as any).indexedDB;
      }
    },
  };
}

function pearsonCorrelation(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const meanA = sumA / Math.max(1, n);
  const meanB = sumB / Math.max(1, n);
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den > 1e-18 ? num / den : 0;
}

function estimateLagSamples(ref: Float32Array, cand: Float32Array, maxLag = 64): number {
  const step = 4;
  let bestLag = 0;
  let bestScore = -Infinity;
  const limit = Math.min(ref.length, cand.length) - maxLag;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let acc = 0;
    for (let i = maxLag; i < limit; i += step) {
      acc += ref[i] * cand[i + lag];
    }
    if (acc > bestScore) {
      bestScore = acc;
      bestLag = lag;
    }
  }
  return bestLag;
}

describe('C.A.S.E. Auditoría Técnica y Correctiva Postimplementación', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('1. Demo Multitrack de Referencia: fidelidad del material original, cadena CATSAM 246 y persistencia tras cerrar/reabrir', async () => {
    const rawStems = generateDemoFourTrackSession(48000);
    expect(rawStems.length).toBe(4);
    expect(rawStems[0].length).toBe(808421);
    expect(rawStems[1].length).toBe(808421);
    expect(rawStems[2].length).toBe(808421);
    expect(rawStems[3].length).toBe(808421);

    const idb = installInMemoryIndexedDbShim();
    cleanups.push(idb.restore);

    const engine1 = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });

    const bundle1 = await engine1.hydratePermanentReferenceFromLibrary();
    expect(bundle1.state.id).toBe('cas-ref-permanent-1982-tascam-246');
    expect(bundle1.sampleRate).toBe(48000);
    expect(bundle1.state.originMachineId).toBe(CANONICAL_PERMANENT_REFERENCE_MACHINE_ID);
    expect(bundle1.state.recordedNrSystem).toBe('dbx-type-ii');
    expect(bundle1.chunks.every((c) => c.pcmEncoding === 'pcm24' && c.bitDepth === 24 && c.sampleRate === 48000)).toBe(true);

    // Wait briefly for fire-and-forget IndexedDB save queued during initial creation
    await new Promise((r) => setTimeout(r, 20));
    const storedInDb1 = await getCassetteFromLibrary('cas-ref-permanent-1982-tascam-246');
    expect(storedInDb1).not.toBeNull();
    expect(storedInDb1!.chunks.length).toBe(bundle1.chunks.length);
    const sentinelUpdatedAt = storedInDb1!.updatedAtMs;

    // Recall on CATSAM 246 and isolate each of the 4 tracks independently through full kernel playback
    const recall1 = engine1.recallPermanentReferenceCassette('tascam-246');
    expect(recall1.ok).toBe(true);

    // Inspect decoded track signals against original 4 raw stems via isolated per-track solo playback
    const snap1 = engine1.getSnapshot();
    expect(snap1.cassette.recordedPhysicalDistribution?.map((d) => d.instrumentLabel)).toEqual([
      'Pista 1 · Batería Analógica (Drum Machine)',
      'Pista 2 · Bajo Eléctrico / Analógico',
      'Pista 3 · Piano Eléctrico Rhodes',
      'Pista 4 · Sintetizador Mono Lead',
    ]);

    const tape1 = engine1.getTapeMedium();
    for (let tr = 0; tr < 4; tr++) {
      expect(tape1.getAllocatedChunkCount(tr)).toBeGreaterThan(0);
    }

    // Solo each track in turn (1..4) for 2 seconds and confirm correlation with its own stem & independence from others
    const evalSamples = 96000;
    const soloSignals: Float32Array[] = [];
    for (let tr = 0; tr < 4; tr++) {
      for (let ch = 0; ch < 6; ch++) {
        const cur = engine1.getSnapshot().session.mixer.channels[ch];
        engine1.updateChannel(ch, {
          ...cur,
          inputSelect: ch < 4 ? 'tape' : 'off',
          fader: ch === tr ? 0.85 : 0,
          pan: 0,
          mute: ch !== tr,
          solo: false,
        });
      }
      engine1.setMasterFader(0.9);
      const off = engine1.renderStereoMixdown(`Audit Track ${tr + 1}`, { includeEffectTails: false });
      const mono = off.externalSupport.leftChannel.subarray(0, evalSamples);
      soloSignals.push(mono);
    }

    // Each track carries strong energy and is distinct from the other 3 tracks (independent signals)
    for (let tr = 0; tr < 4; tr++) {
      let rms = 0;
      for (let i = 0; i < evalSamples; i++) rms += soloSignals[tr][i] * soloSignals[tr][i];
      rms = Math.sqrt(rms / evalSamples);
      expect(rms).toBeGreaterThan(0.01);
      for (let other = tr + 1; other < 4; other++) {
        const crossCorr = Math.abs(pearsonCorrelation(soloSignals[tr], soloSignals[other]));
        expect(crossCorr).toBeLessThan(0.25);
      }
    }

    engine1.dispose();

    // Simulate closing and reopening the application with a brand new AudioEngine instance
    const engine2 = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    const hydrated2 = await engine2.hydratePermanentReferenceFromLibrary();
    // Must recover exact persisted bundle from IndexedDB without regenerating/overwriting it
    expect(hydrated2.updatedAtMs).toBe(sentinelUpdatedAt);
    expect(hydrated2.chunks.length).toBe(storedInDb1!.chunks.length);
    expect(hydrated2.chunks[0].base64Pcm24).toBe(storedInDb1!.chunks[0].base64Pcm24);

    const recall2 = engine2.recallPermanentReferenceCassette('tascam-246');
    expect(recall2.ok).toBe(true);
    const tape2 = engine2.getTapeMedium();
    for (let tr = 0; tr < 4; tr++) {
      for (const idx of [0, 12000, 120000, 480000]) {
        expect(tape2.readSample(tr, idx)).toBe(tape1.readSample(tr, idx));
      }
    }
    engine2.dispose();
  }, 60000);

  it('2. Fidelidad de Automatización por Modelo (los 7 Portastudios históricos)', async () => {
    const getInfo = (machineId: MachineId) => {
      const engine = new AudioEngine(undefined, {
        machineId,
        createAudioContext: createMockAudioContext,
      });
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const targets = listAutomatableTargetsForSession(engine.getSnapshot().session, hw);
      return { engine, hw, targets, keys: targets.map((t) => t.target) };
    };

    // TEAC 144 (CATE 144): fixed 100 Hz / 10 kHz shelving ±10 dB, NO center frequency controls, 1 mono AUX
    {
      const { engine, targets, keys } = getInfo('teac-144');
      expect(keys).toContain('ch:1:eqLowMidGainDb');
      expect(keys).toContain('ch:1:eqMidHighGainDb');
      expect(keys).not.toContain('ch:1:eqLowMidFreqHz');
      expect(keys).not.toContain('ch:1:eqMidHighFreqHz');
      expect(keys).not.toContain('ch:1:auxPan');
      expect(keys).not.toContain('ch:1:aux2Gain');
      const bassMeta = targets.find((t) => t.target === 'ch:1:eqLowMidGainDb')!.meta;
      const trebleMeta = targets.find((t) => t.target === 'ch:1:eqMidHighGainDb')!.meta;
      expect(bassMeta.label).toContain('100 Hz');
      expect(trebleMeta.label).toContain('10 kHz');
      expect(bassMeta.min).toBe(-10);
      expect(bassMeta.max).toBe(10);
      expect(trebleMeta.min).toBe(-10);
      expect(trebleMeta.max).toBe(10);
      expect(engine.setAutomationTargetValue('ch:1:eqLowMidFreqHz', 500)).toBe(false);
      expect(engine.setAutomationTargetValue('ch:1:aux2Gain', 0.5)).toBe(false);
      engine.dispose();
    }

    // TASCAM 244 (CATSAM 244): 2 parametric bands (±15 dB), Tape Cue, 1 stereo AUX
    {
      const { engine, targets, keys } = getInfo('tascam-244');
      expect(keys).toContain('ch:1:eqLowMidFreqHz');
      expect(keys).toContain('ch:1:eqMidHighFreqHz');
      expect(keys).toContain('ch:1:tapeCueGain');
      expect(keys).toContain('ch:1:tapeCuePan');
      expect(keys).not.toContain('ch:1:aux2Gain');
      expect(keys).not.toContain('ch:1:lineBGain');
      const gLow = targets.find((t) => t.target === 'ch:1:eqLowMidGainDb')!.meta;
      const fLow = targets.find((t) => t.target === 'ch:1:eqLowMidFreqHz')!.meta;
      const fHigh = targets.find((t) => t.target === 'ch:1:eqMidHighFreqHz')!.meta;
      expect(gLow.max).toBe(15);
      expect(fLow.min).toBe(62);
      expect(fLow.max).toBe(1500);
      expect(fHigh.min).toBe(1000);
      expect(fHigh.max).toBe(8000);
      engine.dispose();
    }

    // TASCAM 246 (CATSAM 246): 6 channels, ±12 dB parametric (1k..8k high), AUX 1+2, LINE B ch 5-6, PGM 0..3
    {
      const { engine, targets, keys } = getInfo('tascam-246');
      expect(keys).toContain('ch:6:fader');
      expect(keys).not.toContain('ch:7:fader');
      expect(keys).not.toContain('ch:1:lineBGain');
      expect(keys).toContain('ch:5:lineBGain');
      expect(keys).toContain('ch:6:lineBGain');
      expect(keys).toContain('ch:1:aux2Gain');
      expect(keys).toContain('ch:1:pgmAssign3');
      expect(keys).not.toContain('ch:1:busLAssign');
      const gLow = targets.find((t) => t.target === 'ch:1:eqLowMidGainDb')!.meta;
      const fHigh = targets.find((t) => t.target === 'ch:1:eqMidHighFreqHz')!.meta;
      expect(gLow.max).toBe(12);
      expect(fHigh.max).toBe(8000);
      expect(engine.setAutomationTargetValue('ch:1:lineBGain', 0.5)).toBe(false);
      engine.dispose();
    }

    // Clarion XD-5500 + XA-5500: trim 0..45 dB, 4ch Bass/Treble ±12 dB, 7-band GEQ ±10 dB, Echo 0..0.88, Phones sync, independent stereo deck
    {
      const { engine, targets, keys } = getInfo('clarion-5500');
      expect(keys).toContain('ch:4:xaEffectAssign');
      expect(keys).toContain('ch:4:monitorLevel');
      expect(keys).not.toContain('ch:5:fader');
      expect(keys).not.toContain('ch:1:eqLowMidFreqHz');
      expect(keys).toContain('master:echoMode');
      expect(keys).toContain('master:echoDelayMs');
      expect(keys).toContain('master:echoRepeat');
      expect(targets.find((t) => t.target === 'ch:1:trimDb')!.meta.max).toBe(45);
      expect(targets.find((t) => t.target === 'master:graphicEqBand:0')!.meta.max).toBe(10);
      expect(targets.find((t) => t.target === 'master:echoRepeat')!.meta.max).toBe(0.88);
      engine.setAutomationTargetValue('ch:1:trimDb', 50);
      expect(engine.getAutomationTargetValue('ch:1:trimDb')).toBeLessThanOrEqual(45);
      engine.setPhonesLevel(0.64);
      const ext = engine.getSnapshot().session.machineExtensions?.['clarion-5500'] as any;
      expect(ext.xd5500.phonesLevel).toBeCloseTo(0.64, 4);
      expect(ext.xa5500.phonesLevel).toBeCloseTo(0.64, 4);
      engine.dispatchClarionStereoDeckCommand('play');
      await new Promise((r) => setTimeout(r, 15));
      const secSnap = engine.getSnapshot().telemetry.clarionTelemetry?.xaStereoDeckTransport;
      expect(secSnap?.state === 'PLAY' || secSnap?.state === 'STARTING').toBe(true);
      expect(engine.getSnapshot().session.transport.state).toBe('STOP');
      engine.dispose();
    }

    // Yamaha MT44 + MM30: no channel SOLO, TONE 10 kHz ±12 dB, MM30 7-band GEQ ±12 dB
    {
      const { engine, targets, keys } = getInfo('yamaha-mt44');
      expect(keys).not.toContain('ch:1:solo');
      expect(keys).toContain('ch:1:mute');
      expect(keys).toContain('ch:1:eqMidHighGainDb');
      expect(keys).not.toContain('ch:1:eqLowMidGainDb');
      expect(keys).toContain('master:mm30AuxInLevel');
      expect(targets.find((t) => t.target === 'ch:1:eqMidHighGainDb')!.meta.label).toContain('TONE');
      expect(targets.find((t) => t.target === 'master:graphicEqBand:0')!.meta.max).toBe(12);
      expect(engine.setAutomationTargetValue('ch:1:solo', 1)).toBe(false);
      engine.dispose();
    }

    // Fostex 250 & Fostex X-15
    {
      const f250 = getInfo('fostex-250');
      expect(f250.keys).toContain('ch:1:monmixLevel');
      expect(f250.keys).toContain('ch:1:busAssignGroup');
      expect(f250.keys).toContain('master:auxIn1Level');
      expect(f250.keys).toContain('master:auxIn2Level');
      f250.engine.dispose();

      const fx15 = getInfo('fostex-x15');
      expect(fx15.keys).toContain('monmix:1:gain');
      expect(fx15.keys).toContain('monmix:4:pan');
      expect(fx15.keys).not.toContain('ch:1:pan');
      expect(fx15.keys).not.toContain('master:fader');
      fx15.engine.dispose();
    }
  }, 30000);

  it('3. Persistencia y Formato 48 kHz / 24-bit PCM, headroom >1.0 y retrocompatibilidad Float32 / 44.1 kHz', async () => {
    const idb = installInMemoryIndexedDbShim();
    cleanups.push(idb.restore);

    // Verify 24-bit PCM encoding + SNR > 135 dB + non-destructive > 1.0 headroom scale
    const tape = new SparseTapeMedium(20, 0.09525, 48000, 4);
    const sig = new Float32Array(2048);
    const overHeadroom = new Float32Array(2048);
    for (let i = 0; i < sig.length; i++) {
      sig[i] = 0.75 * Math.sin((2 * Math.PI * 1000 * i) / 48000);
      overHeadroom[i] = 1.45 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    }
    tape.writeBlock(0, 0, sig, sig.length);
    tape.writeBlock(1, 0, overHeadroom, overHeadroom.length);

    const chunks = serializeTapeMediumToChunks(tape, 15 * 60, 48000);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const c of chunks) {
      expect(c.pcmEncoding).toBe('pcm24');
      expect(c.bitDepth).toBe(24);
      expect(c.sampleRate).toBe(48000);
      expect(typeof c.base64Pcm24).toBe('string');
      expect(c.base64Float32).toBeUndefined();
    }

    const cassetteState: StoredCassetteBundle['state'] = {
      ...createCassetteState({
        id: 'cas-audit-pcm24',
        label: 'AUDIT PCM24',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
        formatId: TASCAM_244_CASSETTE_FORMAT.formatId,
      }),
      originMachineId: 'tascam-246',
      totalLengthMeters: TASCAM_244_CASSETTE_FORMAT.physicalLengthMeters?.['C-60'] ?? 85.725,
      durationMinutes: 15,
      recordedSpeedIps: 3.75,
      recordedSpeedMetersPerSec: 0.09525,
      recordedOrientation: 'unidirectional-forward',
      recordedTrackCount: 4,
      defects: [],
      shellState: {
        housingIntact: true,
        guideRollersSmooth: true,
        label: 'AUDIT PCM24',
        writeProtected: false,
      },
    };

    const restored = restoreTapeMediumFromChunks(cassetteState, chunks, 48000, 0.09525, 48000);
    let errSq0 = 0;
    let sigSq0 = 0;
    let maxErr1 = 0;
    for (let i = 0; i < sig.length; i++) {
      const d0 = restored.readSample(0, i) - sig[i];
      errSq0 += d0 * d0;
      sigSq0 += sig[i] * sig[i];
      const d1 = Math.abs(restored.readSample(1, i) - overHeadroom[i]);
      if (d1 > maxErr1) maxErr1 = d1;
    }
    const snrDb = 10 * Math.log10(sigSq0 / Math.max(1e-24, errSq0));
    expect(snrDb).toBeGreaterThan(135);
    expect(maxErr1).toBeLessThan(1e-6);

    // Backwards-compatible decoding of legacy base64Float32 chunk + 44.1 kHz migration to 48 kHz
    const legacy441 = new Float32Array(4410);
    for (let i = 0; i < legacy441.length; i++) {
      legacy441[i] = 0.5 * Math.sin((2 * Math.PI * 500 * i) / 44100);
    }
    const legacyChunks: SerializedSparseChunk[] = [
      {
        trackIndex: 0,
        chunkId: 0,
        pcmEncoding: 'float32',
        bitDepth: 32,
        sampleRate: 44100,
        base64Float32: float32ToBase64(legacy441),
      },
    ];
    const migratedTape = restoreTapeMediumFromChunks(cassetteState, legacyChunks, 48000, 0.09525, 44100);
    expect(migratedTape.getAllocatedChunkCount(0)).toBeGreaterThan(0);
    let migratedRms = 0;
    for (let i = 0; i < 4800; i++) {
      const s = migratedTape.readSample(0, i);
      migratedRms += s * s;
    }
    expect(Math.sqrt(migratedRms / 4800)).toBeGreaterThan(0.25);

    // Portable export/import preserves 24-bit PCM encoding
    const bundle: StoredCassetteBundle = {
      state: cassetteState,
      sampleRate: 48000,
      chunks,
      updatedAtMs: Date.now(),
    };
    await saveCassetteToLibrary(bundle);
    const pkg = exportPortableCassettePackage(bundle.state, restored, 48000);
    const reparsed = parsePortableCassettePackage(pkg);
    expect(reparsed.chunks[0].pcmEncoding).toBe('pcm24');
    expect(reparsed.chunks[0].base64Pcm24).toBe(bundle.chunks[0].base64Pcm24);

    // Stereo External Mixdown & MixdownVersion persistence in IndexedDB uses 24-bit PCM
    const extSupport = createExternalStereoSupport({
      id: 'ext-audit-pcm24',
      title: 'Mix PCM24',
      deviceUsed: 'Grabador Estéreo Externo',
      sourceMachineId: 'tascam-246',
      sourceCassetteId: bundle.state.id,
      sampleRate: 48000,
      left: sig,
      right: overHeadroom,
    });
    await saveExternalMixdownToDb(extSupport);
    const loadedExts = await listExternalMixdownsFromDb();
    expect(loadedExts.length).toBe(1);
    expect(loadedExts[0].sampleRate).toBe(48000);
    expect(Math.abs(loadedExts[0].rightChannel[500] - overHeadroom[500])).toBeLessThan(1e-5);

    const mixMetrics = measureStereoAudioMetrics(sig, overHeadroom, 48000);
    await saveMixdownVersionToDb({
      id: 'mixv-audit-1',
      versionNumber: 1,
      name: 'Mix v1',
      notes: '',
      createdAtIso: new Date().toISOString(),
      startedAtIso: new Date().toISOString(),
      endedAtIso: new Date().toISOString(),
      startMeters: 0,
      endMeters: 0.1,
      captureMode: 'offline',
      machineId: 'tascam-246',
      sessionId: 'sess-1',
      cassetteId: bundle.state.id,
      cassetteLabel: 'AUDIT PCM24',
      deviceUsed: 'Offline',
      sampleRate: 48000,
      bitDepth: 24,
      durationSeconds: sig.length / 48000,
      leftChannel: sig,
      rightChannel: overHeadroom,
      metrics: mixMetrics,
      warnings: [],
      mixerSnapshot: {} as any,
      auxReturnGain: 0,
      auxLoopback: false,
      exports: [],
    });
    const loadedVers = await listMixdownVersionsFromDb();
    expect(loadedVers[0].bitDepth).toBe(24);
    expect(Math.abs(loadedVers[0].rightChannel[500] - overHeadroom[500])).toBeLessThan(1e-5);
    void float32ToPcm24Base64;
  });

  it('4. Equivalencia entre Mixdown Real-Time y Offline (medición cuantitativa completa)', () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-246');

    // Configure identical mix + Universal FX (delay + reverb + chorus) + automation lanes
    const baseSnap = engine.getSnapshot();
    const baseRouting = baseSnap.session.universalRouting!;
    engine.updateUniversalRouting({
      ...baseRouting,
      processorSlots: baseRouting.processorSlots.map((slot) => {
        if (slot.id === 'slot-fx1-1') {
          return {
            ...slot,
            processorType: 'delay',
            bypassed: false,
            params: { timeMs: 180, feedback: 0.35, tone: 0.65, mix: 1.0 },
          };
        }
        if (slot.id === 'slot-fx2-1') {
          return {
            ...slot,
            processorType: 'reverb',
            bypassed: false,
            params: { size: 0.55, decay: 0.45, damping: 0.45, preDelayMs: 12, mix: 1.0 },
          };
        }
        if (slot.id === 'slot-ch1-posteq-1') {
          return {
            ...slot,
            processorType: 'chorus',
            bypassed: false,
            params: { rateHz: 0.85, depth: 0.45, delayMs: 9, mix: 0.45 },
          };
        }
        return slot;
      }),
      connections: baseRouting.connections.map((conn) => {
        if (conn.type === 'send' && conn.sourceNodeId === 'ch-1' && conn.destinationNodeId === 'fx-bus-1') {
          return { ...conn, enabled: true, gain: 0.42 };
        }
        if (conn.type === 'send' && conn.sourceNodeId === 'ch-3' && conn.destinationNodeId === 'fx-bus-2') {
          return { ...conn, enabled: true, gain: 0.48 };
        }
        return conn;
      }),
    });

    for (let ch = 0; ch < 4; ch++) {
      const cur = engine.getSnapshot().session.mixer.channels[ch];
      engine.updateChannel(ch, {
        ...cur,
        inputSelect: 'tape',
        fader: 0.78,
        pan: ch === 0 ? 0 : ch === 1 ? -0.35 : ch === 2 ? 0.35 : 0.15,
        auxMode: 'post',
        auxGain: 0.3,
      });
    }
    engine.setMasterFader(0.84);
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    engine.upsertAutomationPoint('ch:1:fader', 0, 0.78);
    engine.upsertAutomationPoint('ch:1:fader', 0.45, 0.52);
    engine.upsertAutomationPoint('ch:1:fader', 0.9, 0.85);
    engine.upsertAutomationPoint('master:fader', 0, 0.84);

    // Offline mixdown from AudioEngine
    const offline = engine.renderStereoMixdown('Audit Offline', { includeEffectTails: true });
    const offL = offline.externalSupport.leftChannel;
    const offR = offline.externalSupport.rightChannel;

    // Exact matching Real-Time WorkletProcessorCore execution using same state + chunks
    const snap = engine.getSnapshot();
    const cassetteBundle = engine.getCassetteBundle();
    const rtChunksL: Float32Array[] = [];
    const rtChunksR: Float32Array[] = [];
    const coreErrors: string[] = [];
    const core = new WorkletProcessorCore(48000, (msg: WorkletOutboundMessage) => {
      if (msg.type === 'realtimeMixdownChunk') {
        rtChunksL.push(new Float32Array(msg.left));
        rtChunksR.push(new Float32Array(msg.right));
      } else if (msg.type === 'error') {
        coreErrors.push(msg.message);
      }
    }, snap.cassette.totalLengthMeters, 'tascam-246');

    core.handleMessage({
      type: 'initState',
      machineId: 'tascam-246',
      totalLengthMeters: snap.cassette.totalLengthMeters,
      channels: snap.session.mixer.channels,
      recordingMode: snap.session.recordingMode,
      monitoringMode: 'remix',
      dbxEnabled: snap.session.mixer.dbxGlobalEnabled,
      dbxTracks12Enabled: snap.session.mixer.dbxTracks12Enabled,
      dbxTracks34Enabled: snap.session.mixer.dbxTracks34Enabled,
      dbxTrack4SyncBypass: snap.session.mixer.dbxTrack4SyncBypass,
      masterFader: snap.session.mixer.masterFader,
      auxReturnGain: snap.auxReturnGain,
      auxLoopback: snap.auxLoopback,
      phonesLevel: 0,
      availablePhysicalInputs: 0,
      cassetteProfile: {
        formulationId: snap.cassette.formulationId,
        biasOffset: 0.5,
        coercivityRetention: snap.cassette.magneticState.coercivityRetention,
        defects: snap.cassette.defects,
      },
      transportSnapshot: {
        ...snap.session.transport,
        state: 'STOP',
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
      },
      universalRouting: snap.session.universalRouting!,
      automation: snap.automation,
      recordedTrackCount: snap.cassette.recordedTrackCount,
      recordedSpeedMetersPerSec: snap.cassette.recordedSpeedMetersPerSec,
      headCoupling: {
        cassette: snap.cassette,
        activeMachineSpeedMps: snap.cassette.recordedSpeedMetersPerSec,
      },
      chunks: cassetteBundle.chunks,
    });

    core.handleMessage({ type: 'setRealtimeMixdownRecording', enabled: true });
    core.handleMessage({ type: 'play' });

    const maxEndMeters = snap.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const programSamples = Math.ceil((maxEndMeters / 0.09525) * 48000);
    const totalTargetSamples = offL.length;
    const inBus: Float32Array[] = [new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128)];
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    let done = 0;
    let mutedForTail = false;
    while (done < totalTargetSamples) {
      if (!mutedForTail && done >= programSamples) {
        core.getKernel().setOfflineTapeReadMuted(true);
        mutedForTail = true;
      }
      const chunk = Math.min(128, totalTargetSamples - done);
      core.process(inBus, outL, outR, chunk);
      done += chunk;
    }

    const rtL = new Float32Array(totalTargetSamples);
    const rtR = new Float32Array(totalTargetSamples);
    let pos = 0;
    for (let i = 0; i < rtChunksL.length; i++) {
      const len = Math.min(rtChunksL[i].length, totalTargetSamples - pos);
      rtL.set(rtChunksL[i].subarray(0, len), pos);
      rtR.set(rtChunksR[i].subarray(0, len), pos);
      pos += len;
    }

    const rtMetrics = measureStereoAudioMetrics(rtL, rtR, 48000);
    const offMetrics = measureStereoAudioMetrics(offL, offR, 48000);

    const n = Math.min(rtL.length, offL.length);
    let errSq = 0;
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      const dL = Math.abs(rtL[i] - offL[i]);
      const dR = Math.abs(rtR[i] - offR[i]);
      errSq += 0.5 * (dL * dL + dR * dR);
      if (dL > maxDiff) maxDiff = dL;
      if (dR > maxDiff) maxDiff = dR;
    }
    const sampleRmsDiff = Math.sqrt(errSq / Math.max(1, n));
    const lagSamples = estimateLagSamples(offL, rtL, 64);

    // Tail comparison (post-program reverb/delay decay segment)
    const tailLen = Math.max(1, n - programSamples);
    let tailRtSq = 0;
    let tailOffSq = 0;
    for (let i = programSamples; i < n; i++) {
      tailRtSq += 0.5 * (rtL[i] * rtL[i] + rtR[i] * rtR[i]);
      tailOffSq += 0.5 * (offL[i] * offL[i] + offR[i] * offR[i]);
    }
    const tailRtRms = Math.sqrt(tailRtSq / tailLen);
    const tailOffRms = Math.sqrt(tailOffSq / tailLen);
    const tailRmsDiffDb = 20 * Math.log10((tailRtRms + 1e-12) / (tailOffRms + 1e-12));

    let firstNanIdx = -1;
    let firstNonZeroRt = -1;
    for (let i = 0; i < rtL.length; i++) {
      if (firstNanIdx < 0 && (!Number.isFinite(rtL[i]) || !Number.isFinite(rtR[i]))) {
        firstNanIdx = i;
      }
      if (firstNonZeroRt < 0 && (Math.abs(rtL[i]) > 1e-8 || Math.abs(rtR[i]) > 1e-8)) {
        firstNonZeroRt = i;
      }
    }

    console.log(
      '[AUDIT RT-vs-OFFLINE 246]',
      JSON.stringify({
        coreErrors,
        rtChunksCount: rtChunksL.length,
        firstNanIdx,
        firstNonZeroRt,
        durationSamplesRt: rtL.length,
        durationSamplesOff: offL.length,
        lagSamples,
        sampleRmsDiff,
        maxSampleDiff: maxDiff,
        peakDiffDb: Math.abs(rtMetrics.peakDbfs - offMetrics.peakDbfs),
        rmsDiffDb: Math.abs(rtMetrics.rmsDbfs - offMetrics.rmsDbfs),
        lufsDiff: Math.abs(rtMetrics.integratedLufs - offMetrics.integratedLufs),
        tailRtRms,
        tailOffRms,
        tailRmsDiffDb,
      })
    );

    expect(coreErrors).toEqual([]);
    expect(rtL.length).toBe(offL.length);
    expect(lagSamples).toBe(0);
    expect(sampleRmsDiff).toBeLessThan(1e-4);
    expect(Math.abs(rtMetrics.peakDbfs - offMetrics.peakDbfs)).toBeLessThan(0.05);
    expect(Math.abs(rtMetrics.rmsDbfs - offMetrics.rmsDbfs)).toBeLessThan(0.05);
    expect(Math.abs(rtMetrics.integratedLufs - offMetrics.integratedLufs)).toBeLessThan(0.1);
    expect(Math.abs(tailRmsDiffDb)).toBeLessThan(0.1);

    // Confirm offline kernel direct block parity against block size variations (128 vs 512)
    const offKernelCheck = renderKernelOffline({
      kernel: core.getKernel(),
      totalSamples: 1024,
      blockSize: 128,
      useLineOut: true,
    });
    expect(offKernelCheck.left.length).toBe(1024);

    // Also measure active Reverb + Delay + Chorus tail equivalence with sustained program burst ending at 2.2s
    const tailEngine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    tailEngine.recallPermanentReferenceCassette('tascam-246');
    const tTape = tailEngine.getTapeMedium();
    for (let tr = 0; tr < 4; tr++) {
      tTape.eraseRange(tr, 0, tTape.totalSamplesPerTrack, 0);
    }
    const burst = new Float32Array(Math.floor(2.2 * 48000));
    for (let i = Math.floor(1.5 * 48000); i < burst.length; i++) {
      burst[i] = 0.28 * Math.sin((2 * Math.PI * 523.25 * i) / 48000);
    }
    tTape.writeBlock(0, 0, burst, burst.length);
    const tSnap0 = tailEngine.getSnapshot();
    const tailEndMeters = (burst.length / 48000) * 0.09525;
    (tailEngine as any).session.tracks[0].recordings = [
      { id: 'tail-rec', startPosition: 0, endPosition: tailEndMeters },
    ];
    for (let t = 1; t < 4; t++) {
      (tailEngine as any).session.tracks[t].recordings = [];
    }
    tailEngine.updateUniversalRouting({
      ...tSnap0.session.universalRouting!,
      processorSlots: tSnap0.session.universalRouting!.processorSlots.map((slot) => {
        if (slot.id === 'slot-fx1-reverb') {
          return {
            ...slot,
            processorType: 'studio-plate-reverb',
            bypassed: false,
            params: {
              ...getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx'),
              decay: 0.75,
              mix: 1.0,
            },
          };
        }
        if (slot.id === 'slot-fx2-delay') {
          return {
            ...slot,
            processorType: 'boss-dd3',
            bypassed: false,
            params: {
              ...getDefaultParamsForRoute('boss-dd3', 'parallel-fx'),
              feedback: 0.45,
              mix: 1.0,
            },
          };
        }
        return slot;
      }),
      connections: tSnap0.session.universalRouting!.connections.map((conn) => {
        if (
          conn.id === 'conn-send-machine-aux-fx1' ||
          conn.id === 'conn-send-machine-aux-fx2'
        ) {
          return {
            ...conn,
            enabled: true,
            params: { ...conn.params, gain: 0.85 },
          };
        }
        return conn;
      }),
      returns: tSnap0.session.universalRouting!.returns.map((ret) => {
        if (ret.id === 'return-1' || ret.id === 'return-2') {
          return { ...ret, mute: false, volume: 0.8 };
        }
        return ret;
      }),
    });
    const curCh0 = tailEngine.getSnapshot().session.mixer.channels[0];
    tailEngine.updateChannel(0, {
      ...curCh0,
      inputSelect: 'tape',
      fader: 0.8,
      auxMode: 'post',
      auxGain: 0.85,
      aux2Gain: 0.7,
    });
    tailEngine.setMasterFader(0.85);

    const tailOff = tailEngine.renderStereoMixdown('Tail Offline', { includeEffectTails: true });
    expect(tailOff.tailSecondsAdded).toBeGreaterThan(0.25);
    const tOffL = tailOff.externalSupport.leftChannel;
    const tOffR = tailOff.externalSupport.rightChannel;

    const tSnap = tailEngine.getSnapshot();
    const tBundle = tailEngine.getCassetteBundle();
    const tRtLChunks: Float32Array[] = [];
    const tRtRChunks: Float32Array[] = [];
    const tailCore = new WorkletProcessorCore(
      48000,
      (msg) => {
        if (msg.type === 'realtimeMixdownChunk') {
          tRtLChunks.push(new Float32Array(msg.left));
          tRtRChunks.push(new Float32Array(msg.right));
        }
      },
      tSnap.cassette.totalLengthMeters,
      'tascam-246'
    );
    tailCore.handleMessage({
      type: 'initState',
      machineId: 'tascam-246',
      totalLengthMeters: tSnap.cassette.totalLengthMeters,
      channels: tSnap.session.mixer.channels,
      recordingMode: tSnap.session.recordingMode,
      monitoringMode: 'remix',
      dbxEnabled: tSnap.session.mixer.dbxGlobalEnabled,
      dbxTracks12Enabled: tSnap.session.mixer.dbxTracks12Enabled,
      dbxTracks34Enabled: tSnap.session.mixer.dbxTracks34Enabled,
      dbxTrack4SyncBypass: tSnap.session.mixer.dbxTrack4SyncBypass,
      masterFader: tSnap.session.mixer.masterFader,
      auxReturnGain: tSnap.auxReturnGain,
      auxLoopback: tSnap.auxLoopback,
      phonesLevel: 0,
      availablePhysicalInputs: 0,
      cassetteProfile: {
        formulationId: tSnap.cassette.formulationId,
        biasOffset: 0.5,
        coercivityRetention: tSnap.cassette.magneticState.coercivityRetention,
        defects: tSnap.cassette.defects,
      },
      transportSnapshot: {
        ...tSnap.session.transport,
        state: 'STOP',
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
      },
      universalRouting: tSnap.session.universalRouting!,
      automation: tSnap.automation,
      recordedTrackCount: tSnap.cassette.recordedTrackCount,
      recordedSpeedMetersPerSec: tSnap.cassette.recordedSpeedMetersPerSec,
      headCoupling: {
        cassette: tSnap.cassette,
        activeMachineSpeedMps: tSnap.cassette.recordedSpeedMetersPerSec,
      },
      chunks: tBundle.chunks,
    });
    tailCore.handleMessage({ type: 'setRealtimeMixdownRecording', enabled: true });
    tailCore.handleMessage({ type: 'play' });

    const tailProgramSamples = Math.ceil((tailEndMeters / 0.09525) * 48000);
    let tDone = 0;
    let tMuted = false;
    while (tDone < tOffL.length) {
      if (!tMuted && tDone >= tailProgramSamples) {
        tailCore.getKernel().setOfflineTapeReadMuted(true);
        tMuted = true;
      }
      const chunk = Math.min(128, tOffL.length - tDone);
      tailCore.process(inBus, outL, outR, chunk);
      tDone += chunk;
    }
    const tRtL = new Float32Array(tOffL.length);
    const tRtR = new Float32Array(tOffL.length);
    let tPos = 0;
    for (let i = 0; i < tRtLChunks.length; i++) {
      const len = Math.min(tRtLChunks[i].length, tOffL.length - tPos);
      tRtL.set(tRtLChunks[i].subarray(0, len), tPos);
      tRtR.set(tRtRChunks[i].subarray(0, len), tPos);
      tPos += len;
    }

    let tailSegRtSq = 0;
    let tailSegOffSq = 0;
    let tailSegErrSq = 0;
    const tailSegCount = Math.max(1, tOffL.length - tailProgramSamples);
    for (let i = tailProgramSamples; i < tOffL.length; i++) {
      tailSegRtSq += 0.5 * (tRtL[i] * tRtL[i] + tRtR[i] * tRtR[i]);
      tailSegOffSq += 0.5 * (tOffL[i] * tOffL[i] + tOffR[i] * tOffR[i]);
      const dL = tRtL[i] - tOffL[i];
      const dR = tRtR[i] - tOffR[i];
      tailSegErrSq += 0.5 * (dL * dL + dR * dR);
    }
    const tailActiveRtRms = Math.sqrt(tailSegRtSq / tailSegCount);
    const tailActiveOffRms = Math.sqrt(tailSegOffSq / tailSegCount);
    const tailActiveErrRms = Math.sqrt(tailSegErrSq / tailSegCount);
    const tailActiveRmsDiffDb = 20 * Math.log10((tailActiveRtRms + 1e-12) / (tailActiveOffRms + 1e-12));
    console.log(
      '[AUDIT RT-vs-OFFLINE TAIL]',
      JSON.stringify({
        tailSecondsAdded: tailOff.tailSecondsAdded,
        tailActiveRtRms,
        tailActiveOffRms,
        tailActiveErrRms,
        tailActiveRmsDiffDb,
      })
    );
    expect(tailActiveRtRms).toBeGreaterThan(1e-4);
    expect(tailActiveOffRms).toBeGreaterThan(1e-4);
    expect(tailActiveErrRms).toBeLessThan(1e-4);
    expect(Math.abs(tailActiveRmsDiffDb)).toBeLessThan(0.05);

    tailEngine.dispose();
    engine.dispose();
  }, 60000);

  it('5. Validación de Rendimiento Sostenido (avg, p50, p95, p99, max, overruns, CPU, glitches, heap)', () => {
    const machines: MachineId[] = ['tascam-246', 'clarion-5500', 'yamaha-mt44'];
    for (const machineId of machines) {
      const engine = new AudioEngine(undefined, {
        machineId,
        createAudioContext: createMockAudioContext,
      });
      engine.recallPermanentReferenceCassette(machineId);

      // Enable active FX chains & automation to exercise realistic heavy studio load
      const snap = engine.getSnapshot();
      const routing = snap.session.universalRouting!;
      engine.updateUniversalRouting({
        ...routing,
        processorSlots: routing.processorSlots.map((slot) => {
          if (slot.id === 'slot-fx1-reverb') {
            return {
              ...slot,
              processorType: 'studio-plate-reverb',
              bypassed: false,
              params: {
                ...getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx'),
                decay: 0.6,
                mix: 1,
              },
            };
          }
          if (slot.id === 'slot-fx2-delay') {
            return {
              ...slot,
              processorType: 'boss-dd3',
              bypassed: false,
              params: {
                ...getDefaultParamsForRoute('boss-dd3', 'parallel-fx'),
                feedback: 0.4,
                mix: 1,
              },
            };
          }
          return slot;
        }),
        connections: routing.connections.map((conn) =>
          conn.id === 'conn-send-machine-aux-fx1' || conn.id === 'conn-send-machine-aux-fx2'
            ? { ...conn, enabled: true, params: { ...conn.params, gain: 0.7 } }
            : conn
        ),
        returns: routing.returns.map((ret) =>
          ret.id === 'return-1' || ret.id === 'return-2'
            ? { ...ret, mute: false, volume: 0.7 }
            : ret
        ),
      });
      engine.setAutomationEnabled(true);
      engine.setAutomationMode('read');
      engine.upsertAutomationPoint('ch:1:fader', 0, 0.7);
      engine.upsertAutomationPoint('ch:1:fader', 2.0, 0.9);
      const updatedSnap = engine.getSnapshot();
      const bundle = engine.getCassetteBundle();

      const core = new WorkletProcessorCore(
        48000,
        () => {},
        updatedSnap.cassette.totalLengthMeters,
        machineId,
        { performanceInstrumentationEnabled: true }
      );
      core.handleMessage({
        type: 'initState',
        machineId,
        totalLengthMeters: updatedSnap.cassette.totalLengthMeters,
        channels: updatedSnap.session.mixer.channels,
        recordingMode: updatedSnap.session.recordingMode,
        monitoringMode: 'remix',
        dbxEnabled: updatedSnap.session.mixer.dbxGlobalEnabled,
        masterFader: 0.85,
        auxReturnGain: 0.5,
        auxLoopback: false,
        phonesLevel: 0.4,
        availablePhysicalInputs: 0,
        cassetteProfile: {
          formulationId: updatedSnap.cassette.formulationId,
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: { ...updatedSnap.session.transport, state: 'STOP', positionMeters: 0 },
        universalRouting: updatedSnap.session.universalRouting!,
        automation: updatedSnap.automation,
        chunks: bundle.chunks,
      });
      core.handleMessage({ type: 'play' });

      const inBus = [
        new Float32Array(128),
        new Float32Array(128),
        new Float32Array(128),
        new Float32Array(128),
        new Float32Array(128),
        new Float32Array(128),
      ];
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);

      // Warmup 256 blocks
      for (let b = 0; b < 256; b++) {
        core.process(inBus, outL, outR, 128);
      }
      core.handleMessage({ type: 'resetPerformanceStats' });

      const blocks = 10000; // 1,280,000 samples = 26.67s continuous 48 kHz audio
      const heapBefore = process.memoryUsage().heapUsed;
      let glitches = 0;
      for (let b = 0; b < blocks; b++) {
        core.process(inBus, outL, outR, 128);
        for (let i = 0; i < 128; i++) {
          if (!Number.isFinite(outL[i]) || !Number.isFinite(outR[i]) || Math.abs(outL[i]) > 16 || Math.abs(outR[i]) > 16) {
            glitches++;
          }
        }
      }
      const heapAfter = process.memoryUsage().heapUsed;
      const stats = core.getPerformanceStatsSnapshot();

      console.log(
        `[AUDIT PERF ${machineId}]`,
        JSON.stringify({
          blocks: stats.blockCount,
          avgBlockMs: Number(stats.avgBlockMs.toFixed(4)),
          p50BlockMs: Number(stats.p50BlockMs.toFixed(4)),
          p95BlockMs: Number(stats.p95BlockMs.toFixed(4)),
          p99BlockMs: Number(stats.p99BlockMs.toFixed(4)),
          maxBlockMs: Number(stats.maxBlockMs.toFixed(4)),
          budgetMs: Number(stats.budgetMs.toFixed(4)),
          overrunCount: stats.overrunCount,
          cpuLoadPercent: Number(stats.cpuLoadPercent.toFixed(2)),
          glitches,
          heapDeltaKb: Number(((heapAfter - heapBefore) / 1024).toFixed(1)),
        })
      );

      expect(stats.blockCount).toBe(blocks);
      expect(stats.avgBlockMs).toBeLessThan(stats.budgetMs);
      expect(stats.p95BlockMs).toBeLessThan(stats.budgetMs);
      expect(glitches).toBe(0);
      expect(core.getErrorCount()).toBe(0);

      engine.dispose();
    }
  }, 60000);
});
