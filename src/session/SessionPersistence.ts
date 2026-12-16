import {
  base64ToFloat32,
  float32ToPcm24Base64,
  parsePortableCassettePackage,
  pcm24Base64ToFloat32,
  StoredCassetteBundle,
} from '../cassette/CassetteLibrary';
import { ExternalStereoSupport } from './ExternalMixdown';
import {
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  MixdownStoragePreferences,
  MixdownVersionRecord,
} from './MixdownExporter';
import { normalizeLoadedSession, Tascam244Session } from './Session';

const DB_NAME = 'tascam_244_studio_v1';
const DB_VERSION = 2;
const STORE_CASSETTES = 'cassettes';
const STORE_SESSIONS = 'sessions';
const STORE_EXTERNAL_MIXES = 'externalMixdowns';
const STORE_MIXDOWN_VERSIONS = 'mixdownVersions';
const STORE_MIXDOWN_PREFS = 'mixdownStoragePrefs';
const MIXDOWN_PREFS_LOCAL_KEY = 'case_mixdown_storage_prefs_v1';

export interface StoredExternalMixdown {
  id: string;
  title: string;
  format: ExternalStereoSupport['format'];
  deviceUsed: string;
  sourceMachineId: string;
  sourceCassetteId: string;
  sampleRate: number;
  durationSeconds: number;
  createdAtIso: string;
  pcmEncoding?: 'pcm24' | 'float32';
  bitDepth?: 24 | 32;
  leftPcmScale?: number;
  rightPcmScale?: number;
  leftBase64: string;
  rightBase64: string;
}

export type StoredMixdownVersionRecord = Omit<
  MixdownVersionRecord,
  'leftChannel' | 'rightChannel'
> & {
  pcmEncoding?: 'pcm24' | 'float32';
  leftPcmScale?: number;
  rightPcmScale?: number;
  leftBase64: string;
  rightBase64: string;
};

export interface PortableSessionPackage {
  packageType: 'tascam-244-session';
  schemaVersion: 1 | 2;
  exportedAtIso: string;
  session: Tascam244Session;
  cassette?: StoredCassetteBundle;
  secondaryCassette?: StoredCassetteBundle;
  mixdownVersions?: StoredMixdownVersionRecord[];
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openStudioDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) {
    return cachedDbPromise;
  }
  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CASSETTES)) {
        db.createObjectStore(STORE_CASSETTES, { keyPath: 'state.id' });
      }
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_EXTERNAL_MIXES)) {
        db.createObjectStore(STORE_EXTERNAL_MIXES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_MIXDOWN_VERSIONS)) {
        db.createObjectStore(STORE_MIXDOWN_VERSIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_MIXDOWN_PREFS)) {
        db.createObjectStore(STORE_MIXDOWN_PREFS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedDbPromise = null;
      };
      db.onversionchange = () => {
        cachedDbPromise = null;
        try {
          db.close();
        } catch {
          // ignore
        }
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDbPromise = null;
      reject(req.error);
    };
  });
  return cachedDbPromise;
}

export async function saveCassetteToLibrary(bundle: StoredCassetteBundle): Promise<void> {
  const existing = await getCassetteFromLibrary(bundle.state.id).catch(() => null);
  if (existing?.state?.isPermanentReference && !bundle.state.isPermanentReference) {
    throw new Error(
      'No se puede sobrescribir la cinta de referencia permanente con un soporte editable.'
    );
  }
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CASSETTES, 'readwrite');
    tx.objectStore(STORE_CASSETTES).put(bundle);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLibraryCassettes(): Promise<StoredCassetteBundle[]> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CASSETTES, 'readonly');
    const req = tx.objectStore(STORE_CASSETTES).getAll();
    req.onsuccess = () => {
      const list = (req.result as StoredCassetteBundle[]) || [];
      list.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getCassetteFromLibrary(
  cassetteId: string
): Promise<StoredCassetteBundle | null> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CASSETTES, 'readonly');
    const req = tx.objectStore(STORE_CASSETTES).get(cassetteId);
    req.onsuccess = () => {
      resolve((req.result as StoredCassetteBundle | undefined) ?? null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteCassetteFromLibrary(cassetteId: string): Promise<void> {
  const existing = await getCassetteFromLibrary(cassetteId).catch(() => null);
  if (
    existing?.state?.isPermanentReference ||
    cassetteId === 'cas-ref-permanent-1982-tascam-246'
  ) {
    throw new Error('No se puede eliminar la cinta de referencia permanente de la biblioteca.');
  }
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CASSETTES, 'readwrite');
    tx.objectStore(STORE_CASSETTES).delete(cassetteId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveSessionToDb(session: Tascam244Session): Promise<void> {
  const db = await openStudioDb();
  // IndexedDB put() runs structured clone implicitly; avoid an intermediate JSON stringify/parse copy.
  const updated: Tascam244Session = {
    ...session,
    productionMetadata: {
      ...session.productionMetadata,
      updatedAtIso: new Date().toISOString(),
    },
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readwrite');
    tx.objectStore(STORE_SESSIONS).put(updated);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listSessionsFromDb(): Promise<Tascam244Session[]> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readonly');
    const req = tx.objectStore(STORE_SESSIONS).getAll();
    req.onsuccess = () => {
      const list = ((req.result as Tascam244Session[]) || []).map((s) =>
        normalizeLoadedSession(s)
      );
      list.sort((a, b) =>
        b.productionMetadata.updatedAtIso.localeCompare(a.productionMetadata.updatedAtIso)
      );
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteSessionFromDb(sessionId: string): Promise<void> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readwrite');
    tx.objectStore(STORE_SESSIONS).delete(sessionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveExternalMixdownToDb(support: ExternalStereoSupport): Promise<void> {
  const db = await openStudioDb();
  const encL = float32ToPcm24Base64(support.leftChannel);
  const encR = float32ToPcm24Base64(support.rightChannel);
  const record: StoredExternalMixdown = {
    id: support.id,
    title: support.title,
    format: support.format,
    deviceUsed: support.deviceUsed,
    sourceMachineId: support.sourceMachineId,
    sourceCassetteId: support.sourceCassetteId,
    sampleRate: support.sampleRate,
    durationSeconds: support.durationSeconds,
    createdAtIso: support.createdAtIso,
    pcmEncoding: 'pcm24',
    bitDepth: 24,
    ...(encL.peakScale > 1.0 ? { leftPcmScale: encL.peakScale } : {}),
    ...(encR.peakScale > 1.0 ? { rightPcmScale: encR.peakScale } : {}),
    leftBase64: encL.base64Pcm24,
    rightBase64: encR.base64Pcm24,
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EXTERNAL_MIXES, 'readwrite');
    tx.objectStore(STORE_EXTERNAL_MIXES).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listExternalMixdownsFromDb(): Promise<ExternalStereoSupport[]> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EXTERNAL_MIXES, 'readonly');
    const req = tx.objectStore(STORE_EXTERNAL_MIXES).getAll();
    req.onsuccess = () => {
      const rows = (req.result as StoredExternalMixdown[]) || [];
      const mapped: ExternalStereoSupport[] = rows.map((r) => {
        const isPcm24 = r.pcmEncoding === 'pcm24' || r.bitDepth === 24;
        return {
          id: r.id,
          title: r.title,
          format: r.format,
          deviceUsed: r.deviceUsed,
          sourceMachineId: r.sourceMachineId,
          sourceCassetteId: r.sourceCassetteId,
          sampleRate: r.sampleRate,
          durationSeconds: r.durationSeconds,
          createdAtIso: r.createdAtIso,
          leftChannel: isPcm24
            ? pcm24Base64ToFloat32(r.leftBase64, r.leftPcmScale ?? 1.0)
            : base64ToFloat32(r.leftBase64),
          rightChannel: isPcm24
            ? pcm24Base64ToFloat32(r.rightBase64, r.rightPcmScale ?? 1.0)
            : base64ToFloat32(r.rightBase64),
        };
      });
      mapped.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
      resolve(mapped);
    };
    req.onerror = () => reject(req.error);
  });
}

export function serializeMixdownVersionRecord(
  version: MixdownVersionRecord
): StoredMixdownVersionRecord {
  const { leftChannel, rightChannel, ...rest } = version;
  const encL = float32ToPcm24Base64(leftChannel);
  const encR = float32ToPcm24Base64(rightChannel);
  return {
    ...rest,
    bitDepth: 24,
    pcmEncoding: 'pcm24',
    ...(encL.peakScale > 1.0 ? { leftPcmScale: encL.peakScale } : {}),
    ...(encR.peakScale > 1.0 ? { rightPcmScale: encR.peakScale } : {}),
    leftBase64: encL.base64Pcm24,
    rightBase64: encR.base64Pcm24,
  };
}

export function hydrateMixdownVersionRecord(
  stored: StoredMixdownVersionRecord
): MixdownVersionRecord {
  const { leftBase64, rightBase64, pcmEncoding, leftPcmScale, rightPcmScale, ...rest } = stored;
  const isPcm24 = pcmEncoding === 'pcm24';
  return {
    ...rest,
    leftChannel: isPcm24
      ? pcm24Base64ToFloat32(leftBase64, leftPcmScale ?? 1.0)
      : base64ToFloat32(leftBase64),
    rightChannel: isPcm24
      ? pcm24Base64ToFloat32(rightBase64, rightPcmScale ?? 1.0)
      : base64ToFloat32(rightBase64),
    exports: Array.isArray(rest.exports) ? rest.exports : [],
    warnings: Array.isArray(rest.warnings) ? rest.warnings : [],
  };
}

export async function saveMixdownVersionToDb(version: MixdownVersionRecord): Promise<void> {
  const db = await openStudioDb();
  const record = serializeMixdownVersionRecord(version);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MIXDOWN_VERSIONS, 'readwrite');
    tx.objectStore(STORE_MIXDOWN_VERSIONS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listMixdownVersionsFromDb(filter?: {
  sessionId?: string;
  cassetteId?: string;
}): Promise<MixdownVersionRecord[]> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MIXDOWN_VERSIONS, 'readonly');
    const req = tx.objectStore(STORE_MIXDOWN_VERSIONS).getAll();
    req.onsuccess = () => {
      const rows = (req.result as StoredMixdownVersionRecord[]) || [];
      let mapped = rows.map(hydrateMixdownVersionRecord);
      if (filter?.sessionId || filter?.cassetteId) {
        mapped = mapped.filter(
          (v) =>
            (filter.sessionId && v.sessionId === filter.sessionId) ||
            (filter.cassetteId && v.cassetteId === filter.cassetteId)
        );
      }
      mapped.sort((a, b) => b.versionNumber - a.versionNumber || b.createdAtIso.localeCompare(a.createdAtIso));
      resolve(mapped);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteMixdownVersionFromDb(versionId: string): Promise<void> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MIXDOWN_VERSIONS, 'readwrite');
    tx.objectStore(STORE_MIXDOWN_VERSIONS).delete(versionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveMixdownStoragePrefsToDb(
  prefs: MixdownStoragePreferences
): Promise<void> {
  const serializable = {
    id: 'default',
    defaultFolderLabel: prefs.defaultFolderLabel,
    lastFolderLabel: prefs.lastFolderLabel,
    lastSubfolder: prefs.lastSubfolder,
    exportedFilesIndex: prefs.exportedFilesIndex,
    abSlotAId: prefs.abSlotAId ?? null,
    abSlotBId: prefs.abSlotBId ?? null,
  };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(MIXDOWN_PREFS_LOCAL_KEY, JSON.stringify(serializable));
    } catch {
      // ignore storage quota errors
    }
  }
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openStudioDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MIXDOWN_PREFS, 'readwrite');
      tx.objectStore(STORE_MIXDOWN_PREFS).put({
        ...serializable,
        directoryHandle: prefs.directoryHandle ?? null,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Some browsers reject storing FileSystemDirectoryHandle in IndexedDB; retry without handle
    try {
      const db = await openStudioDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_MIXDOWN_PREFS, 'readwrite');
        tx.objectStore(STORE_MIXDOWN_PREFS).put({
          ...serializable,
          directoryHandle: null,
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  }
}

export async function loadMixdownStoragePrefsFromDb(): Promise<MixdownStoragePreferences> {
  let fallback = { ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES };
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(MIXDOWN_PREFS_LOCAL_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<MixdownStoragePreferences>;
        fallback = {
          ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
          ...parsed,
          exportedFilesIndex: Array.isArray(parsed.exportedFilesIndex)
            ? parsed.exportedFilesIndex
            : [],
          directoryHandle: null,
        };
      }
    } catch {
      // ignore
    }
  }
  if (typeof indexedDB === 'undefined') {
    return fallback;
  }
  try {
    const db = await openStudioDb();
    const stored = await new Promise<
      (MixdownStoragePreferences & { id?: string }) | undefined
    >((resolve, reject) => {
      const tx = db.transaction(STORE_MIXDOWN_PREFS, 'readonly');
      const req = tx.objectStore(STORE_MIXDOWN_PREFS).get('default');
      req.onsuccess = () =>
        resolve(req.result as (MixdownStoragePreferences & { id?: string }) | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!stored) return fallback;
    return {
      defaultFolderLabel: stored.defaultFolderLabel || fallback.defaultFolderLabel,
      lastFolderLabel: stored.lastFolderLabel || fallback.lastFolderLabel,
      lastSubfolder: stored.lastSubfolder ?? fallback.lastSubfolder,
      directoryHandle: stored.directoryHandle ?? null,
      exportedFilesIndex: Array.isArray(stored.exportedFilesIndex)
        ? stored.exportedFilesIndex
        : fallback.exportedFilesIndex,
    };
  } catch {
    return fallback;
  }
}

export function exportPortableSessionPackage(
  session: Tascam244Session,
  cassette?: StoredCassetteBundle,
  secondaryCassette?: StoredCassetteBundle,
  mixdownVersions?: MixdownVersionRecord[]
): string {
  const pkg: PortableSessionPackage = {
    packageType: 'tascam-244-session',
    schemaVersion: mixdownVersions && mixdownVersions.length > 0 ? 2 : 1,
    exportedAtIso: new Date().toISOString(),
    session,
    cassette,
    ...(secondaryCassette ? { secondaryCassette } : {}),
    ...(mixdownVersions && mixdownVersions.length > 0
      ? { mixdownVersions: mixdownVersions.map(serializeMixdownVersionRecord) }
      : {}),
  };
  return JSON.stringify(pkg);
}

export function parsePortableSessionPackage(jsonText: string): {
  session: Tascam244Session;
  cassette?: StoredCassetteBundle;
  secondaryCassette?: StoredCassetteBundle;
  mixdownVersions?: MixdownVersionRecord[];
} {
  const parsed = JSON.parse(jsonText) as PortableSessionPackage;
  if (parsed?.packageType === 'tascam-244-session' && parsed.session) {
    return {
      session: normalizeLoadedSession(parsed.session),
      cassette: parsed.cassette,
      secondaryCassette: parsed.secondaryCassette,
      ...(Array.isArray(parsed.mixdownVersions)
        ? {
            mixdownVersions: parsed.mixdownVersions.map(hydrateMixdownVersionRecord),
          }
        : {}),
    };
  }
  // Fallback if user drops a standalone cassette package into importer
  const cas = parsePortableCassettePackage(jsonText);
  throw new Error(`El archivo es un cassette ("${cas.state.shellState.label}"), usá el importador de cassettes.`);
}
