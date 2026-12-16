import {
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resolveSessionSampleRate,
  SessionSampleRate,
} from '../audio/AudioStandard';
import {
  encodePcmWav,
  encodePcmWavCooperative,
  EncodeWavCooperativeOptions,
  WavEncodeAbortedError,
} from '../audio/wavEncoder';
import { CassetteState } from '../cassette/Cassette';
import { StoredCassetteBundle } from '../cassette/CassetteLibrary';
import { MachineId } from '../machines/Machine';
import { ChannelMixerState, normalizeLoadedSession, Tascam244Session } from './Session';

export interface DecodedWavAudio {
  sampleRate: number;
  numChannels: number;
  bitDepth: number;
  audioFormat: number;
  channels: Float32Array[];
}

export function decodePcmWav(buffer: ArrayBuffer): DecodedWavAudio {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 44) {
    throw new Error('Archivo WAV inválido o truncado (< 44 bytes).');
  }
  const view = new DataView(buffer);
  const readTag = (offset: number): string =>
    String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    );

  if (readTag(0) !== 'RIFF' || readTag(8) !== 'WAVE') {
    throw new Error('Encabezado RIFF/WAVE inválido.');
  }

  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 48000;
  let bitDepth = 24;
  let fmtFound = false;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  const totalBytes = buffer.byteLength;
  while (offset + 8 <= totalBytes) {
    const chunkId = readTag(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadOffset = offset + 8;
    const clampedSize = Math.max(0, Math.min(chunkSize, totalBytes - payloadOffset));

    if (chunkId === 'fmt ' && clampedSize >= 16) {
      fmtFound = true;
      audioFormat = view.getUint16(payloadOffset, true);
      numChannels = Math.max(1, view.getUint16(payloadOffset + 2, true));
      sampleRate = Math.max(8000, view.getUint32(payloadOffset + 4, true));
      bitDepth = view.getUint16(payloadOffset + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = payloadOffset;
      dataSize = clampedSize;
    }

    const padded = chunkSize + (chunkSize % 2 === 1 ? 1 : 0);
    if (padded <= 0 && chunkSize === 0) {
      offset = payloadOffset;
    } else {
      offset = payloadOffset + padded;
    }
  }

  if (!fmtFound || dataOffset < 0) {
    throw new Error('El archivo WAV no contiene chunks fmt y data válidos.');
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`Formato WAV no soportado (audioFormat=${audioFormat}). Se requiere PCM lineal o IEEE float.`);
  }
  if (bitDepth !== 16 && bitDepth !== 24 && bitDepth !== 32) {
    throw new Error(`Profundidad de bits no soportada (${bitDepth}-bit). Se admite 16, 24 o 32 bits.`);
  }

  const bytesPerSample = bitDepth / 8;
  const frameBytes = bytesPerSample * numChannels;
  const numFrames = frameBytes > 0 ? Math.floor(dataSize / frameBytes) : 0;
  const channels = Array.from({ length: numChannels }, () => new Float32Array(numFrames));

  let pos = dataOffset;
  if (audioFormat === 3 && bitDepth === 32) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        channels[ch][i] = view.getFloat32(pos, true);
        pos += 4;
      }
    }
  } else if (bitDepth === 32) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const v = view.getInt32(pos, true);
        channels[ch][i] = v < 0 ? v / 0x80000000 : v / 0x7fffffff;
        pos += 4;
      }
    }
  } else if (bitDepth === 24) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const b0 = view.getUint8(pos);
        const b1 = view.getUint8(pos + 1);
        const b2 = view.getUint8(pos + 2);
        let signed = b0 | (b1 << 8) | (b2 << 16);
        if (signed & 0x800000) signed |= ~0xffffff;
        channels[ch][i] = signed < 0 ? signed / 0x800000 : signed / 0x7fffff;
        pos += 3;
      }
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const v = view.getInt16(pos, true);
        channels[ch][i] = v < 0 ? v / 0x8000 : v / 0x7fff;
        pos += 2;
      }
    }
  }

  return {
    sampleRate,
    numChannels,
    bitDepth,
    audioFormat,
    channels,
  };
}

export interface ProjectTrackFileEntry {
  trackNumber: number;
  relativePath: string; // e.g. "Audio/Track_01.wav"
  sampleRate: SessionSampleRate;
  sampleCount: number;
  durationSeconds: number;
  bitDepth: 24;
  present: boolean;
  hasSignal: boolean;
  checksum: string;
}

export interface ProjectHardwareRoutingEntry {
  channelNumber: number;
  inputSelect: ChannelMixerState['inputSelect'];
  audioInputDeviceId: string;
  audioInputDeviceLabel: string;
  audioInputChannel: number;
  recArmed: boolean;
}

export interface ProjectBackupEntry {
  id: string;
  relativePath: string;
  createdAtIso: string;
  contentHash: string;
  sampleRate: SessionSampleRate;
}

export interface CaseProjectManifest {
  packageType: 'case-project-manifest';
  schemaVersion: 1;
  projectId: string;
  name: string;
  machineId: MachineId;
  sampleRate: SessionSampleRate;
  createdAtIso: string;
  updatedAtIso: string;
  storageMode: 'directory' | 'indexeddb' | 'portable';
  autosaveEnabled: boolean;
  lastBackupId?: string;
  lastBackupContentHash?: string;
  contentHash: string;
  trackFiles: ProjectTrackFileEntry[];
  audioRoutingSnapshot: ProjectHardwareRoutingEntry[];
  session: Tascam244Session;
  cassette: CassetteState;
  secondaryCassette?: StoredCassetteBundle | null;
}

export interface PortableCaseProjectBundle {
  packageType: 'case-portable-project';
  schemaVersion: 1;
  manifest: CaseProjectManifest;
  /** Base64-encoded 24-bit PCM WAV files keyed by relativePath ("Audio/Track_01.wav") */
  audioWavBase64: Record<string, string>;
  backups?: Array<{
    entry: ProjectBackupEntry;
    bundleJson?: string;
  }>;
}

export interface MissingProjectAudioTrack {
  trackNumber: number;
  relativePath: string;
  reason: string;
}

export interface MissingProjectDevice {
  channelNumber: number;
  deviceId: string;
  deviceLabel: string;
  physicalChannel: number;
}

export interface ProjectOpenInspection {
  ok: boolean;
  manifest: CaseProjectManifest;
  missingAudioTracks: MissingProjectAudioTrack[];
  missingDevices: MissingProjectDevice[];
  warnings: string[];
  availableBackups: ProjectBackupEntry[];
}

export interface ProjectDirectoryAdapter {
  readonly kind: 'browser-fsa' | 'memory';
  readonly name: string;
  readText(relativePath: string): Promise<string | null>;
  readBinary(relativePath: string): Promise<ArrayBuffer | null>;
  writeText(relativePath: string, content: string): Promise<void>;
  writeBinary(relativePath: string, data: ArrayBuffer | Uint8Array): Promise<void>;
  listFiles(dirRelativePath: string): Promise<string[]>;
  exists(relativePath: string): Promise<boolean>;
}

interface FileSystemWritableLike {
  write(data: string | BufferSource): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemFileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritableLike>;
}

export interface FileSystemDirectoryHandleLike {
  kind: 'directory';
  name: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FileSystemDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandleLike>;
  entries?: () => AsyncIterable<[string, { kind: 'file' | 'directory'; name: string }]>;
}

function splitRelativePath(relativePath: string): { dirs: string[]; fileName: string } {
  const parts = relativePath
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== '.');
  if (parts.length === 0) {
    throw new Error('Ruta relativa vacía.');
  }
  const fileName = parts[parts.length - 1];
  return { dirs: parts.slice(0, -1), fileName };
}

export function isFileSystemDirectoryPickerSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as { showDirectoryPicker?: unknown };
  return typeof win.showDirectoryPicker === 'function';
}

export async function pickProjectDirectoryWithBrowserUi(): Promise<ProjectDirectoryAdapter | null> {
  if (!isFileSystemDirectoryPickerSupported()) {
    throw new Error(
      'Este navegador no admite acceso directo a carpetas (File System Access API). Usá almacenamiento local o paquete portable .caseproj.json.'
    );
  }
  const win = window as unknown as {
    showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandleLike>;
  };
  try {
    const handle = await win.showDirectoryPicker({ mode: 'readwrite' });
    return createBrowserDirectoryAdapter(handle);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    throw err;
  }
}

export function createBrowserDirectoryAdapter(
  rootHandle: FileSystemDirectoryHandleLike
): ProjectDirectoryAdapter {
  const navigateDir = async (dirs: string[], create: boolean): Promise<FileSystemDirectoryHandleLike | null> => {
    let current = rootHandle;
    for (const d of dirs) {
      try {
        current = await current.getDirectoryHandle(d, { create });
      } catch {
        return null;
      }
    }
    return current;
  };

  return {
    kind: 'browser-fsa',
    name: rootHandle.name || 'Proyecto C.A.S.E.',
    async readText(relativePath: string): Promise<string | null> {
      const { dirs, fileName } = splitRelativePath(relativePath);
      const dir = await navigateDir(dirs, false);
      if (!dir) return null;
      try {
        const fh = await dir.getFileHandle(fileName, { create: false });
        const file = await fh.getFile();
        return await file.text();
      } catch {
        return null;
      }
    },
    async readBinary(relativePath: string): Promise<ArrayBuffer | null> {
      const { dirs, fileName } = splitRelativePath(relativePath);
      const dir = await navigateDir(dirs, false);
      if (!dir) return null;
      try {
        const fh = await dir.getFileHandle(fileName, { create: false });
        const file = await fh.getFile();
        return await file.arrayBuffer();
      } catch {
        return null;
      }
    },
    async writeText(relativePath: string, content: string): Promise<void> {
      const { dirs, fileName } = splitRelativePath(relativePath);
      const dir = await navigateDir(dirs, true);
      if (!dir) throw new Error(`No se pudo crear carpeta para ${relativePath}`);
      const fh = await dir.getFileHandle(fileName, { create: true });
      const writable = await fh.createWritable();
      await writable.write(content);
      await writable.close();
    },
    async writeBinary(relativePath: string, data: ArrayBuffer | Uint8Array): Promise<void> {
      const { dirs, fileName } = splitRelativePath(relativePath);
      const dir = await navigateDir(dirs, true);
      if (!dir) throw new Error(`No se pudo crear carpeta para ${relativePath}`);
      const fh = await dir.getFileHandle(fileName, { create: true });
      const writable = await fh.createWritable();
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
      await writable.write(bytes);
      await writable.close();
    },
    async listFiles(dirRelativePath: string): Promise<string[]> {
      const cleanDirs = dirRelativePath
        .split('/')
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && p !== '.');
      const dir = await navigateDir(cleanDirs, false);
      if (!dir || typeof dir.entries !== 'function') return [];
      const out: string[] = [];
      for await (const [entryName, handle] of dir.entries()) {
        if (handle.kind === 'file') out.push(entryName);
      }
      return out.sort();
    },
    async exists(relativePath: string): Promise<boolean> {
      const { dirs, fileName } = splitRelativePath(relativePath);
      const dir = await navigateDir(dirs, false);
      if (!dir) return false;
      try {
        await dir.getFileHandle(fileName, { create: false });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export interface MemoryProjectDirectoryAdapter extends ProjectDirectoryAdapter {
  deleteFile(relativePath: string): void;
  getFileMap(): Map<string, Uint8Array>;
}

export function createMemoryDirectoryAdapter(name = 'Proyecto_Memoria'): MemoryProjectDirectoryAdapter {
  const files = new Map<string, Uint8Array>();
  const normalize = (p: string) =>
    p
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== '.')
      .join('/');

  return {
    kind: 'memory',
    name,
    async readText(relativePath: string): Promise<string | null> {
      const bytes = files.get(normalize(relativePath));
      if (!bytes) return null;
      return new TextDecoder().decode(bytes);
    },
    async readBinary(relativePath: string): Promise<ArrayBuffer | null> {
      const bytes = files.get(normalize(relativePath));
      if (!bytes) return null;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return copy.buffer;
    },
    async writeText(relativePath: string, content: string): Promise<void> {
      files.set(normalize(relativePath), new TextEncoder().encode(content));
    },
    async writeBinary(relativePath: string, data: ArrayBuffer | Uint8Array): Promise<void> {
      const src = data instanceof Uint8Array ? data : new Uint8Array(data);
      const copy = new Uint8Array(src.byteLength);
      copy.set(src);
      files.set(normalize(relativePath), copy);
    },
    async listFiles(dirRelativePath: string): Promise<string[]> {
      const prefix = normalize(dirRelativePath);
      const prefixWithSlash = prefix ? `${prefix}/` : '';
      const out: string[] = [];
      for (const key of files.keys()) {
        if (!prefixWithSlash) {
          if (!key.includes('/')) out.push(key);
        } else if (key.startsWith(prefixWithSlash)) {
          const rest = key.slice(prefixWithSlash.length);
          if (!rest.includes('/')) out.push(rest);
        }
      }
      return out.sort();
    },
    async exists(relativePath: string): Promise<boolean> {
      return files.has(normalize(relativePath));
    },
    deleteFile(relativePath: string): void {
      files.delete(normalize(relativePath));
    },
    getFileMap(): Map<string, Uint8Array> {
      return files;
    },
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export class ProjectSaveDeferredError extends Error {
  constructor(message = 'Guardado diferido por transporte activo o cambio de proyecto.') {
    super(message);
    this.name = 'ProjectSaveDeferredError';
  }
}

function fnv1aHexBytes(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= bytes[i] ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

async function fnv1aHexBytesCooperative(
  bytes: Uint8Array,
  budgetMs = 5,
  shouldCancel?: () => boolean
): Promise<string> {
  if (bytes.length <= 2_000_000) {
    return fnv1aHexBytes(bytes);
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const sliceSize = 1_500_000;
  let sliceStart = nowMs();
  for (let start = 0; start < bytes.length; start += sliceSize) {
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
    const end = Math.min(bytes.length, start + sliceSize);
    for (let i = start; i < end; i++) {
      h1 ^= bytes[i];
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= bytes[i] ^ (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    if (end < bytes.length && budgetMs > 0 && nowMs() - sliceStart >= budgetMs) {
      await yieldToMainThread();
      if (shouldCancel?.()) throw new ProjectSaveDeferredError();
      sliceStart = nowMs();
    }
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function fnv1aHexString(str: string): string {
  return fnv1aHexBytes(new TextEncoder().encode(str));
}

function bufferHasSignal(buf: Float32Array): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (Math.abs(buf[i]) > 1e-7) return true;
  }
  return false;
}

async function bufferHasSignalCooperative(
  buf: Float32Array,
  budgetMs = 5,
  shouldCancel?: () => boolean
): Promise<boolean> {
  if (buf.length <= 262_144) {
    return bufferHasSignal(buf);
  }
  const sliceSize = 262_144;
  let sliceStartMs = nowMs();
  for (let start = 0; start < buf.length; start += sliceSize) {
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
    const end = Math.min(buf.length, start + sliceSize);
    for (let i = start; i < end; i++) {
      if (Math.abs(buf[i]) > 1e-7) return true;
    }
    if (end < buf.length && budgetMs > 0 && nowMs() - sliceStartMs >= budgetMs) {
      await yieldToMainThread();
      if (shouldCancel?.()) throw new ProjectSaveDeferredError();
      sliceStartMs = nowMs();
    }
  }
  return false;
}

export function formatTrackWavRelativePath(trackNumber: number): string {
  return `Audio/Track_${String(trackNumber).padStart(2, '0')}.wav`;
}

export function buildAudioRoutingSnapshot(
  session: Tascam244Session,
  detectedDevices: ReadonlyArray<{ deviceId: string; label: string }>
): ProjectHardwareRoutingEntry[] {
  return session.mixer.channels.map((ch, idx) => {
    const devId = ch.audioInputDeviceId ?? 'default';
    const found = detectedDevices.find((d) => d.deviceId === devId);
    const label =
      found?.label ??
      (devId === 'test-synth'
        ? 'Sinte de prueba interno'
        : devId === 'default'
          ? 'Entrada predeterminada'
          : devId);
    return {
      channelNumber: idx + 1,
      inputSelect: ch.inputSelect,
      audioInputDeviceId: devId,
      audioInputDeviceLabel: label,
      audioInputChannel: ch.audioInputChannel ?? 1,
      recArmed: ch.recArmed !== false,
    };
  });
}

export interface SaveWavFileArtifact {
  relativePath: string;
  arrayBuffer: ArrayBuffer;
  checksum: string;
  base64?: string;
}

export interface CachedProjectTrackArtifact {
  trackNumber: number;
  sampleRate: SessionSampleRate;
  projectName: string;
  tapeInstanceId: number | null;
  revision: number | null;
  bufferRef: Float32Array;
  sampleCount: number;
  trackEntry: ProjectTrackFileEntry;
  arrayBuffer: ArrayBuffer;
  base64?: string;
}

export class ProjectSaveIncrementalCache {
  private projectId: string | null = null;
  private readonly trackArtifacts = new Map<number, CachedProjectTrackArtifact>();
  private readonly directoryWrittenChecksums = new WeakMap<
    ProjectDirectoryAdapter,
    Map<string, string>
  >();
  public lastBackupId?: string;
  public lastBackupContentHash?: string;

  public reset(projectId?: string): void {
    this.projectId = projectId ?? null;
    this.trackArtifacts.clear();
    this.lastBackupId = undefined;
    this.lastBackupContentHash = undefined;
  }

  public ensureProject(projectId: string): void {
    if (this.projectId !== projectId) {
      this.reset(projectId);
    }
  }

  public getTrackArtifact(trackNumber: number): CachedProjectTrackArtifact | undefined {
    return this.trackArtifacts.get(trackNumber);
  }

  public setTrackArtifact(artifact: CachedProjectTrackArtifact): void {
    this.trackArtifacts.set(artifact.trackNumber, artifact);
  }

  public setTrackBase64(trackNumber: number, checksum: string, base64: string): void {
    const existing = this.trackArtifacts.get(trackNumber);
    if (existing && existing.trackEntry.checksum === checksum) {
      existing.base64 = base64;
    }
  }

  public getWrittenChecksum(adapter: ProjectDirectoryAdapter, relativePath: string): string | undefined {
    return this.directoryWrittenChecksums.get(adapter)?.get(relativePath);
  }

  public markWrittenChecksum(
    adapter: ProjectDirectoryAdapter,
    relativePath: string,
    checksum: string
  ): void {
    let map = this.directoryWrittenChecksums.get(adapter);
    if (!map) {
      map = new Map<string, string>();
      this.directoryWrittenChecksums.set(adapter, map);
    }
    map.set(relativePath, checksum);
  }
}

export interface SaveProjectPayload {
  projectId: string;
  name: string;
  machineId: MachineId;
  sampleRate: SessionSampleRate;
  createdAtIso?: string;
  storageMode: 'directory' | 'indexeddb' | 'portable';
  autosaveEnabled: boolean;
  lastBackupId?: string;
  lastBackupContentHash?: string;
  session: Tascam244Session;
  cassette: CassetteState;
  secondaryCassette?: StoredCassetteBundle | null;
  trackBuffers: ReadonlyArray<Float32Array>;
  detectedDevices: ReadonlyArray<{ deviceId: string; label: string }>;
  createBackup?: boolean;
  tapeInstanceId?: number;
  trackRevisions?: ReadonlyArray<number>;
  incrementalCache?: ProjectSaveIncrementalCache;
  shouldAbort?: () => boolean;
}

export interface SaveProjectResult {
  manifest: CaseProjectManifest;
  backupCreated: boolean;
  skippedDuplicateBackup: boolean;
  backupEntry?: ProjectBackupEntry;
  wavFiles: SaveWavFileArtifact[];
  skippedWavPaths?: string[];
  writtenWavPaths?: string[];
}

function computeCanonicalManifestHash(
  payload: SaveProjectPayload,
  trackEntries: ProjectTrackFileEntry[],
  clonedSession?: Tascam244Session
): string {
  const sessionBase =
    clonedSession ?? (JSON.parse(JSON.stringify(payload.session)) as Tascam244Session);
  // Ignore volatile timestamps/history ticks when checking whether state actually changed
  const canonicalSession = sessionBase.productionMetadata
    ? {
        ...sessionBase,
        productionMetadata: {
          ...sessionBase.productionMetadata,
          updatedAtIso: '',
        },
      }
    : sessionBase;
  const canonical = JSON.stringify({
    name: payload.name,
    machineId: payload.machineId,
    sampleRate: payload.sampleRate,
    session: canonicalSession,
    cassetteId: payload.cassette.id,
    cassetteLabel: payload.cassette.shellState.label,
    cassetteFormulation: payload.cassette.formulationId,
    cassetteWriteProtected: Boolean(payload.cassette.shellState.writeProtected),
    tracks: trackEntries.map((t) => ({
      n: t.trackNumber,
      len: t.sampleCount,
      sr: t.sampleRate,
      c: t.checksum,
    })),
  });
  return fnv1aHexString(canonical);
}

export interface EncodeTrackPcmWavOptions {
  projectName: string;
  trackNumber: number;
  sampleRate: SessionSampleRate;
  exportDateIso?: string;
  reuseBuffer?: ArrayBuffer;
}

export interface EncodeTrackPcmWavCooperativeOptions extends EncodeTrackPcmWavOptions {
  blockSamples?: number;
  budgetMs?: number;
  shouldCancel?: () => boolean;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  onBlockProcessed?: EncodeWavCooperativeOptions['onBlockProcessed'];
}

export function encodeTrackPcmWav(
  pcm: Float32Array,
  options: EncodeTrackPcmWavOptions
): ArrayBuffer {
  const stableExportDate = options.exportDateIso || '2026-01-01T00:00:00.000Z';
  return encodePcmWav([pcm], options.sampleRate, {
    bitDepth: PROJECT_PCM_BIT_DEPTH,
    dither: false,
    reuseBuffer: options.reuseBuffer,
    metadata: {
      projectName: options.projectName,
      mixName: `Track ${String(options.trackNumber).padStart(2, '0')}`,
      exportDateIso: stableExportDate,
    },
  });
}

export async function encodeTrackPcmWavCooperative(
  pcm: Float32Array,
  options: EncodeTrackPcmWavCooperativeOptions
): Promise<ArrayBuffer> {
  const stableExportDate = options.exportDateIso || '2026-01-01T00:00:00.000Z';
  try {
    return await encodePcmWavCooperative([pcm], options.sampleRate, {
      bitDepth: PROJECT_PCM_BIT_DEPTH,
      dither: false,
      reuseBuffer: options.reuseBuffer,
      blockSamples: options.blockSamples,
      budgetMs: options.budgetMs,
      shouldCancel: options.shouldCancel,
      signal: options.signal,
      onProgress: options.onProgress,
      onBlockProcessed: options.onBlockProcessed,
      metadata: {
        projectName: options.projectName,
        mixName: `Track ${String(options.trackNumber).padStart(2, '0')}`,
        exportDateIso: stableExportDate,
      },
    });
  } catch (err) {
    if (err instanceof WavEncodeAbortedError) {
      throw new ProjectSaveDeferredError();
    }
    throw err;
  }
}

export function buildProjectSaveArtifacts(payload: SaveProjectPayload): {
  manifest: CaseProjectManifest;
  wavFiles: SaveWavFileArtifact[];
} {
  const sampleRate = resolveSessionSampleRate(payload.sampleRate, PROJECT_SAMPLE_RATE);
  const nowIso = new Date().toISOString();
  const trackCount = Math.max(4, payload.trackBuffers.length);
  const trackFiles: ProjectTrackFileEntry[] = [];
  const wavFiles: SaveWavFileArtifact[] = [];
  const cache = payload.incrementalCache;
  if (cache) {
    cache.ensureProject(payload.projectId);
  }
  const tapeInstanceId = payload.tapeInstanceId ?? null;
  const emptyFallback = new Float32Array(0);

  for (let i = 0; i < trackCount; i++) {
    const trackNumber = i + 1;
    const relativePath = formatTrackWavRelativePath(trackNumber);
    const pcm = payload.trackBuffers[i] ?? emptyFallback;
    const trackRevision =
      payload.trackRevisions && i < payload.trackRevisions.length
        ? payload.trackRevisions[i]
        : null;
    const cached = cache?.getTrackArtifact(trackNumber);
    const canReuseCached =
      cached !== undefined &&
      cached.sampleRate === sampleRate &&
      cached.projectName === payload.name &&
      cached.bufferRef === pcm &&
      cached.sampleCount === pcm.length &&
      (tapeInstanceId !== null && trackRevision !== null
        ? cached.tapeInstanceId === tapeInstanceId && cached.revision === trackRevision
        : cached.tapeInstanceId === null && cached.revision === null);

    if (canReuseCached) {
      trackFiles.push(cached.trackEntry);
      wavFiles.push({
        relativePath,
        arrayBuffer: cached.arrayBuffer,
        checksum: cached.trackEntry.checksum,
        base64: cached.base64,
      });
      continue;
    }

    const stableExportDate =
      payload.session.productionMetadata?.updatedAtIso ||
      payload.createdAtIso ||
      '2026-01-01T00:00:00.000Z';
    const wavBuf = encodeTrackPcmWav(pcm, {
      projectName: payload.name,
      trackNumber,
      sampleRate,
      exportDateIso: stableExportDate,
    });
    const checksum = fnv1aHexBytes(
      new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    );
    const trackEntry: ProjectTrackFileEntry = {
      trackNumber,
      relativePath,
      sampleRate,
      sampleCount: pcm.length,
      durationSeconds: pcm.length / sampleRate,
      bitDepth: 24,
      present: true,
      hasSignal: bufferHasSignal(pcm),
      checksum,
    };
    cache?.setTrackArtifact({
      trackNumber,
      sampleRate,
      projectName: payload.name,
      tapeInstanceId,
      revision: trackRevision,
      bufferRef: pcm,
      sampleCount: pcm.length,
      trackEntry,
      arrayBuffer: wavBuf,
    });
    wavFiles.push({ relativePath, arrayBuffer: wavBuf, checksum });
    trackFiles.push(trackEntry);
  }

  const clonedSession = JSON.parse(JSON.stringify(payload.session)) as Tascam244Session;
  const contentHash = computeCanonicalManifestHash(payload, trackFiles, clonedSession);
  const cleanSession: Tascam244Session = {
    ...clonedSession,
    sampleRate,
    productionMetadata: {
      ...clonedSession.productionMetadata,
      title: payload.name,
      updatedAtIso: nowIso,
    },
  };

  const manifest: CaseProjectManifest = {
    packageType: 'case-project-manifest',
    schemaVersion: 1,
    projectId: payload.projectId,
    name: payload.name,
    machineId: payload.machineId,
    sampleRate,
    createdAtIso: payload.createdAtIso ?? nowIso,
    updatedAtIso: nowIso,
    storageMode: payload.storageMode,
    autosaveEnabled: payload.autosaveEnabled,
    lastBackupId: payload.lastBackupId ?? cache?.lastBackupId,
    lastBackupContentHash: payload.lastBackupContentHash ?? cache?.lastBackupContentHash,
    contentHash,
    trackFiles,
    audioRoutingSnapshot: buildAudioRoutingSnapshot(cleanSession, payload.detectedDevices),
    session: cleanSession,
    cassette: JSON.parse(JSON.stringify(payload.cassette)) as CassetteState,
    secondaryCassette: payload.secondaryCassette
      ? (JSON.parse(JSON.stringify(payload.secondaryCassette)) as StoredCassetteBundle)
      : null,
  };

  return { manifest, wavFiles };
}

export async function buildProjectSaveArtifactsAsync(
  payload: SaveProjectPayload,
  options: {
    budgetMs?: number;
    blockSamples?: number;
    shouldCancel?: () => boolean;
    signal?: AbortSignal;
    onTrackEncodeBlock?: EncodeWavCooperativeOptions['onBlockProcessed'];
  } = {}
): Promise<{
  manifest: CaseProjectManifest;
  wavFiles: SaveWavFileArtifact[];
}> {
  const budgetMs = options.budgetMs ?? 5;
  const rawShouldCancel = options.shouldCancel ?? payload.shouldAbort;
  const shouldCancel =
    rawShouldCancel || options.signal
      ? () => Boolean(options.signal?.aborted || rawShouldCancel?.())
      : undefined;
  if (shouldCancel?.()) throw new ProjectSaveDeferredError();

  const sampleRate = resolveSessionSampleRate(payload.sampleRate, PROJECT_SAMPLE_RATE);
  const nowIso = new Date().toISOString();
  const trackCount = Math.max(4, payload.trackBuffers.length);
  const trackFiles: ProjectTrackFileEntry[] = [];
  const wavFiles: SaveWavFileArtifact[] = [];
  const cache = payload.incrementalCache;
  if (cache) {
    cache.ensureProject(payload.projectId);
  }
  const tapeInstanceId = payload.tapeInstanceId ?? null;
  const emptyFallback = new Float32Array(0);
  let sliceStartMs = nowMs();

  for (let i = 0; i < trackCount; i++) {
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
    const trackNumber = i + 1;
    const relativePath = formatTrackWavRelativePath(trackNumber);
    const pcm = payload.trackBuffers[i] ?? emptyFallback;
    const trackRevision =
      payload.trackRevisions && i < payload.trackRevisions.length
        ? payload.trackRevisions[i]
        : null;
    const cached = cache?.getTrackArtifact(trackNumber);
    const canReuseCached =
      cached !== undefined &&
      cached.sampleRate === sampleRate &&
      cached.projectName === payload.name &&
      cached.bufferRef === pcm &&
      cached.sampleCount === pcm.length &&
      (tapeInstanceId !== null && trackRevision !== null
        ? cached.tapeInstanceId === tapeInstanceId && cached.revision === trackRevision
        : cached.tapeInstanceId === null && cached.revision === null);

    if (canReuseCached) {
      trackFiles.push(cached.trackEntry);
      wavFiles.push({
        relativePath,
        arrayBuffer: cached.arrayBuffer,
        checksum: cached.trackEntry.checksum,
        base64: cached.base64,
      });
      continue;
    }

    const stableExportDate =
      payload.session.productionMetadata?.updatedAtIso ||
      payload.createdAtIso ||
      '2026-01-01T00:00:00.000Z';
    const wavBuf = await encodeTrackPcmWavCooperative(pcm, {
      projectName: payload.name,
      trackNumber,
      sampleRate,
      exportDateIso: stableExportDate,
      budgetMs,
      blockSamples: options.blockSamples,
      shouldCancel,
      signal: options.signal,
      onBlockProcessed: options.onTrackEncodeBlock,
    });
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
    sliceStartMs = nowMs();

    const checksum = await fnv1aHexBytesCooperative(
      new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
      budgetMs,
      shouldCancel
    );
    const hasSignal = await bufferHasSignalCooperative(pcm, budgetMs, shouldCancel);
    sliceStartMs = nowMs();
    const trackEntry: ProjectTrackFileEntry = {
      trackNumber,
      relativePath,
      sampleRate,
      sampleCount: pcm.length,
      durationSeconds: pcm.length / sampleRate,
      bitDepth: 24,
      present: true,
      hasSignal,
      checksum,
    };
    cache?.setTrackArtifact({
      trackNumber,
      sampleRate,
      projectName: payload.name,
      tapeInstanceId,
      revision: trackRevision,
      bufferRef: pcm,
      sampleCount: pcm.length,
      trackEntry,
      arrayBuffer: wavBuf,
    });
    wavFiles.push({ relativePath, arrayBuffer: wavBuf, checksum });
    trackFiles.push(trackEntry);

    if (i < trackCount - 1 && budgetMs > 0 && nowMs() - sliceStartMs >= budgetMs) {
      await yieldToMainThread();
      if (shouldCancel?.()) throw new ProjectSaveDeferredError();
      sliceStartMs = nowMs();
    }
  }

  if (budgetMs > 0 && nowMs() - sliceStartMs >= budgetMs) {
    await yieldToMainThread();
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
  }

  const clonedSession = JSON.parse(JSON.stringify(payload.session)) as Tascam244Session;
  const contentHash = computeCanonicalManifestHash(payload, trackFiles, clonedSession);
  const cleanSession: Tascam244Session = {
    ...clonedSession,
    sampleRate,
    productionMetadata: {
      ...clonedSession.productionMetadata,
      title: payload.name,
      updatedAtIso: nowIso,
    },
  };

  const manifest: CaseProjectManifest = {
    packageType: 'case-project-manifest',
    schemaVersion: 1,
    projectId: payload.projectId,
    name: payload.name,
    machineId: payload.machineId,
    sampleRate,
    createdAtIso: payload.createdAtIso ?? nowIso,
    updatedAtIso: nowIso,
    storageMode: payload.storageMode,
    autosaveEnabled: payload.autosaveEnabled,
    lastBackupId: payload.lastBackupId ?? cache?.lastBackupId,
    lastBackupContentHash: payload.lastBackupContentHash ?? cache?.lastBackupContentHash,
    contentHash,
    trackFiles,
    audioRoutingSnapshot: buildAudioRoutingSnapshot(cleanSession, payload.detectedDevices),
    session: cleanSession,
    cassette: JSON.parse(JSON.stringify(payload.cassette)) as CassetteState,
    secondaryCassette: payload.secondaryCassette
      ? (JSON.parse(JSON.stringify(payload.secondaryCassette)) as StoredCassetteBundle)
      : null,
  };

  return { manifest, wavFiles };
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

async function arrayBufferToBase64Cooperative(
  buf: ArrayBuffer,
  budgetMs = 5,
  shouldCancel?: () => boolean
): Promise<string> {
  const bytes = new Uint8Array(buf);
  if (bytes.length <= 262_144) {
    return arrayBufferToBase64(buf);
  }
  if (typeof btoa !== 'function') {
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
    return Buffer.from(bytes).toString('base64');
  }
  // 32766 is a multiple of 3 (<= 0x8000), so concatenating btoa() slices produces exact Base64 with padding only on final slice.
  const sliceBytes = 32766;
  const parts: string[] = [];
  let sliceStartMs = nowMs();
  for (let i = 0; i < bytes.length; i += sliceBytes) {
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
    const sub = bytes.subarray(i, i + sliceBytes);
    parts.push(btoa(String.fromCharCode(...sub)));
    if (i + sliceBytes < bytes.length && budgetMs > 0 && nowMs() - sliceStartMs >= budgetMs) {
      await yieldToMainThread();
      if (shouldCancel?.()) throw new ProjectSaveDeferredError();
      sliceStartMs = nowMs();
    }
  }
  return parts.join('');
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out.buffer;
  }
  const buf = Buffer.from(b64, 'base64');
  const out = new Uint8Array(buf.byteLength);
  out.set(buf);
  return out.buffer;
}

export function serializePortableProjectBundle(
  manifest: CaseProjectManifest,
  wavFiles: ReadonlyArray<{
    relativePath: string;
    arrayBuffer: ArrayBuffer;
    checksum?: string;
    base64?: string;
  }>,
  incrementalCache?: ProjectSaveIncrementalCache
): PortableCaseProjectBundle {
  const audioWavBase64: Record<string, string> = {};
  for (let i = 0; i < wavFiles.length; i++) {
    const wf = wavFiles[i];
    let b64 = wf.base64;
    if (!b64) {
      b64 = arrayBufferToBase64(wf.arrayBuffer);
      wf.base64 = b64;
      if (incrementalCache && wf.checksum) {
        incrementalCache.setTrackBase64(i + 1, wf.checksum, b64);
      }
    }
    audioWavBase64[wf.relativePath] = b64;
  }
  return {
    packageType: 'case-portable-project',
    schemaVersion: 1,
    manifest,
    audioWavBase64,
  };
}

export async function serializePortableProjectBundleAsync(
  manifest: CaseProjectManifest,
  wavFiles: ReadonlyArray<{
    relativePath: string;
    arrayBuffer: ArrayBuffer;
    checksum?: string;
    base64?: string;
  }>,
  incrementalCache?: ProjectSaveIncrementalCache,
  options: { budgetMs?: number; shouldCancel?: () => boolean } = {}
): Promise<PortableCaseProjectBundle> {
  const budgetMs = options.budgetMs ?? 5;
  const shouldCancel = options.shouldCancel;
  const audioWavBase64: Record<string, string> = {};
  let sliceStartMs = nowMs();

  for (let i = 0; i < wavFiles.length; i++) {
    if (shouldCancel?.()) throw new ProjectSaveDeferredError();
    const wf = wavFiles[i];
    let b64 = wf.base64;
    if (!b64) {
      b64 = await arrayBufferToBase64Cooperative(wf.arrayBuffer, budgetMs, shouldCancel);
      wf.base64 = b64;
      if (incrementalCache && wf.checksum) {
        incrementalCache.setTrackBase64(i + 1, wf.checksum, b64);
      }
      if (i < wavFiles.length - 1 && budgetMs > 0 && nowMs() - sliceStartMs >= budgetMs) {
        await yieldToMainThread();
        if (shouldCancel?.()) throw new ProjectSaveDeferredError();
        sliceStartMs = nowMs();
      }
    }
    audioWavBase64[wf.relativePath] = b64;
  }
  return {
    packageType: 'case-portable-project',
    schemaVersion: 1,
    manifest,
    audioWavBase64,
  };
}

export async function saveProjectToDirectory(
  adapter: ProjectDirectoryAdapter,
  payload: SaveProjectPayload
): Promise<SaveProjectResult> {
  const { manifest, wavFiles } = await buildProjectSaveArtifactsAsync(
    {
      ...payload,
      storageMode: 'directory',
    },
    { shouldCancel: payload.shouldAbort }
  );

  const shouldCreateBackup = Boolean(payload.createBackup);
  let latestExistingHash =
    payload.lastBackupContentHash ?? payload.incrementalCache?.lastBackupContentHash;
  if (shouldCreateBackup && !latestExistingHash) {
    // Check latest existing backup in Backups/ only when hash isn't already known
    const existingBackupFiles = await adapter.listFiles('Backups');
    if (existingBackupFiles.length > 0) {
      const latestName = existingBackupFiles[existingBackupFiles.length - 1];
      const latestRaw = await adapter.readText(`Backups/${latestName}`);
      if (latestRaw) {
        try {
          const parsed = JSON.parse(latestRaw) as PortableCaseProjectBundle;
          latestExistingHash = parsed?.manifest?.contentHash;
        } catch {
          // ignore corrupted prior backup
        }
      }
    }
  }

  const isDuplicateBackup =
    shouldCreateBackup && Boolean(latestExistingHash && latestExistingHash === manifest.contentHash);

  let backupEntry: ProjectBackupEntry | undefined;
  let backupCreated = false;

  if (shouldCreateBackup && !isDuplicateBackup) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupId = `bkp-${stamp}-${manifest.contentHash.slice(0, 6)}`;
    const backupPath = `Backups/${backupId}.caseproj.json`;
    manifest.lastBackupId = backupId;
    manifest.lastBackupContentHash = manifest.contentHash;
    const backupBundle = await serializePortableProjectBundleAsync(
      manifest,
      wavFiles,
      payload.incrementalCache,
      { shouldCancel: payload.shouldAbort }
    );
    if (payload.shouldAbort?.()) {
      throw new ProjectSaveDeferredError();
    }
    await adapter.writeText(backupPath, JSON.stringify(backupBundle, null, 2));
    backupCreated = true;
    backupEntry = {
      id: backupId,
      relativePath: backupPath,
      createdAtIso: manifest.updatedAtIso,
      contentHash: manifest.contentHash,
      sampleRate: manifest.sampleRate,
    };
  } else if (latestExistingHash) {
    manifest.lastBackupContentHash = latestExistingHash;
  }

  const skippedWavPaths: string[] = [];
  const writtenWavPaths: string[] = [];
  for (const wf of wavFiles) {
    const cachedChecksum = payload.incrementalCache?.getWrittenChecksum(adapter, wf.relativePath);
    if (cachedChecksum === wf.checksum && (await adapter.exists(wf.relativePath))) {
      skippedWavPaths.push(wf.relativePath);
      continue;
    }
    await adapter.writeBinary(wf.relativePath, wf.arrayBuffer);
    payload.incrementalCache?.markWrittenChecksum(adapter, wf.relativePath, wf.checksum);
    writtenWavPaths.push(wf.relativePath);
  }
  await adapter.writeText('Session/Proyecto.case', JSON.stringify(manifest, null, 2));

  if (payload.incrementalCache) {
    if (manifest.lastBackupId) {
      payload.incrementalCache.lastBackupId = manifest.lastBackupId;
    }
    if (manifest.lastBackupContentHash) {
      payload.incrementalCache.lastBackupContentHash = manifest.lastBackupContentHash;
    }
  }

  return {
    manifest,
    backupCreated,
    skippedDuplicateBackup: shouldCreateBackup && isDuplicateBackup,
    backupEntry,
    wavFiles,
    skippedWavPaths,
    writtenWavPaths,
  };
}

export async function saveProjectCopyToDirectory(
  targetAdapter: ProjectDirectoryAdapter,
  payload: Omit<SaveProjectPayload, 'projectId' | 'createdAtIso' | 'lastBackupId' | 'lastBackupContentHash'> & {
    newName: string;
  }
): Promise<SaveProjectResult> {
  const newProjectId = `proj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const nowIso = new Date().toISOString();
  const clonedSession = JSON.parse(JSON.stringify(payload.session)) as Tascam244Session;
  clonedSession.id = `sess-${newProjectId}`;
  clonedSession.productionMetadata = {
    ...clonedSession.productionMetadata,
    title: payload.newName,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  };
  return saveProjectToDirectory(targetAdapter, {
    ...payload,
    incrementalCache: undefined,
    projectId: newProjectId,
    name: payload.newName,
    createdAtIso: nowIso,
    session: clonedSession,
    createBackup: true,
  });
}

export function findMissingHardwareDevices(
  routingSnapshot: ReadonlyArray<ProjectHardwareRoutingEntry>,
  availableInputDevices: ReadonlyArray<{ deviceId: string; label: string; isVirtual?: boolean }>
): MissingProjectDevice[] {
  const missing: MissingProjectDevice[] = [];
  for (const entry of routingSnapshot) {
    const id = entry.audioInputDeviceId;
    if (!id || id === 'default' || id === 'test-synth') continue;
    const found = availableInputDevices.some((d) => d.deviceId === id);
    if (!found) {
      missing.push({
        channelNumber: entry.channelNumber,
        deviceId: id,
        deviceLabel: entry.audioInputDeviceLabel || id,
        physicalChannel: entry.audioInputChannel,
      });
    }
  }
  return missing;
}

export async function openProjectFromDirectory(
  adapter: ProjectDirectoryAdapter,
  availableInputDevices: ReadonlyArray<{ deviceId: string; label: string; isVirtual?: boolean }>
): Promise<{
  inspection: ProjectOpenInspection;
  trackBuffers: Array<Float32Array | null>;
}> {
  const rawManifest = await adapter.readText('Session/Proyecto.case');
  if (!rawManifest) {
    throw new Error('No se encontró el archivo Session/Proyecto.case en la carpeta seleccionada.');
  }
  let parsed: CaseProjectManifest;
  try {
    parsed = JSON.parse(rawManifest) as CaseProjectManifest;
  } catch {
    throw new Error('El archivo Session/Proyecto.case está dañado o no es JSON válido.');
  }
  if (!parsed || parsed.packageType !== 'case-project-manifest' || !parsed.session || !parsed.cassette) {
    throw new Error('Formato de proyecto C.A.S.E. inválido en Session/Proyecto.case.');
  }

  const normalizedSession = normalizeLoadedSession(parsed.session);
  const sampleRate = resolveSessionSampleRate(parsed.sampleRate ?? normalizedSession.sampleRate, PROJECT_SAMPLE_RATE);
  normalizedSession.sampleRate = sampleRate;

  const missingAudioTracks: MissingProjectAudioTrack[] = [];
  const warnings: string[] = [];
  const trackEntries = parsed.trackFiles?.length
    ? parsed.trackFiles
    : [1, 2, 3, 4].map((n) => ({
        trackNumber: n,
        relativePath: formatTrackWavRelativePath(n),
        sampleRate,
        sampleCount: 0,
        durationSeconds: 0,
        bitDepth: 24 as const,
        present: false,
        hasSignal: false,
        checksum: '',
      }));

  const trackBuffers: Array<Float32Array | null> = [];
  for (const tf of trackEntries) {
    const bin = await adapter.readBinary(tf.relativePath);
    if (!bin) {
      trackBuffers.push(null);
      if (tf.hasSignal || tf.sampleCount > 0 || tf.present) {
        missingAudioTracks.push({
          trackNumber: tf.trackNumber,
          relativePath: tf.relativePath,
          reason: 'Archivo WAV faltante en la carpeta Audio/',
        });
        warnings.push(`Falta archivo de audio esperado: ${tf.relativePath} (Pista ${tf.trackNumber}).`);
      }
      continue;
    }
    try {
      const decoded = decodePcmWav(bin);
      trackBuffers.push(decoded.channels[0] ?? new Float32Array(0));
    } catch (err) {
      trackBuffers.push(null);
      const reason = err instanceof Error ? err.message : 'WAV ilegible';
      missingAudioTracks.push({
        trackNumber: tf.trackNumber,
        relativePath: tf.relativePath,
        reason,
      });
      warnings.push(`No se pudo decodificar ${tf.relativePath}: ${reason}`);
    }
  }

  const routingSnapshot =
    parsed.audioRoutingSnapshot && parsed.audioRoutingSnapshot.length > 0
      ? parsed.audioRoutingSnapshot
      : buildAudioRoutingSnapshot(normalizedSession, []);
  const missingDevices = findMissingHardwareDevices(routingSnapshot, availableInputDevices);
  for (const md of missingDevices) {
    warnings.push(
      `Dispositivo de hardware ausente en CH ${md.channelNumber}: "${md.deviceLabel}" (Entrada física ${md.physicalChannel}). Asignación preservada.`
    );
  }

  const backupNames = await adapter.listFiles('Backups');
  const availableBackups: ProjectBackupEntry[] = [];
  for (const name of backupNames) {
    const rel = `Backups/${name}`;
    const text = await adapter.readText(rel);
    if (!text) continue;
    try {
      const b = JSON.parse(text) as PortableCaseProjectBundle;
      if (b?.manifest) {
        availableBackups.push({
          id: b.manifest.lastBackupId ?? name.replace(/\.caseproj\.json$/i, ''),
          relativePath: rel,
          createdAtIso: b.manifest.updatedAtIso,
          contentHash: b.manifest.contentHash,
          sampleRate: b.manifest.sampleRate,
        });
      }
    } catch {
      // skip invalid backup
    }
  }

  return {
    inspection: {
      ok: missingAudioTracks.length === 0 && missingDevices.length === 0,
      manifest: {
        ...parsed,
        sampleRate,
        session: normalizedSession,
        audioRoutingSnapshot: routingSnapshot,
      },
      missingAudioTracks,
      missingDevices,
      warnings,
      availableBackups,
    },
    trackBuffers,
  };
}

export function parsePortableProjectBundle(
  rawJson: string,
  availableInputDevices: ReadonlyArray<{ deviceId: string; label: string; isVirtual?: boolean }>
): {
  inspection: ProjectOpenInspection;
  trackBuffers: Array<Float32Array | null>;
} {
  let parsed: PortableCaseProjectBundle;
  try {
    parsed = JSON.parse(rawJson) as PortableCaseProjectBundle;
  } catch {
    throw new Error('El paquete .caseproj.json no es un JSON válido.');
  }
  if (!parsed || parsed.packageType !== 'case-portable-project' || !parsed.manifest) {
    throw new Error('El archivo seleccionado no corresponde a un paquete de proyecto C.A.S.E.');
  }
  const manifest = parsed.manifest;
  const normalizedSession = normalizeLoadedSession(manifest.session);
  const sampleRate = resolveSessionSampleRate(manifest.sampleRate ?? normalizedSession.sampleRate, PROJECT_SAMPLE_RATE);
  normalizedSession.sampleRate = sampleRate;

  const missingAudioTracks: MissingProjectAudioTrack[] = [];
  const warnings: string[] = [];
  const trackBuffers: Array<Float32Array | null> = [];

  for (const tf of manifest.trackFiles ?? []) {
    const b64 = parsed.audioWavBase64?.[tf.relativePath];
    if (!b64) {
      trackBuffers.push(null);
      if (tf.hasSignal || tf.sampleCount > 0) {
        missingAudioTracks.push({
          trackNumber: tf.trackNumber,
          relativePath: tf.relativePath,
          reason: 'Audio ausente dentro del paquete portable',
        });
        warnings.push(`Falta ${tf.relativePath} en el paquete portable.`);
      }
      continue;
    }
    try {
      const decoded = decodePcmWav(base64ToArrayBuffer(b64));
      trackBuffers.push(decoded.channels[0] ?? new Float32Array(0));
    } catch (err) {
      trackBuffers.push(null);
      const reason = err instanceof Error ? err.message : 'WAV corrupto';
      missingAudioTracks.push({
        trackNumber: tf.trackNumber,
        relativePath: tf.relativePath,
        reason,
      });
      warnings.push(`Error decodificando ${tf.relativePath}: ${reason}`);
    }
  }

  const routingSnapshot =
    manifest.audioRoutingSnapshot && manifest.audioRoutingSnapshot.length > 0
      ? manifest.audioRoutingSnapshot
      : buildAudioRoutingSnapshot(normalizedSession, []);
  const missingDevices = findMissingHardwareDevices(routingSnapshot, availableInputDevices);
  for (const md of missingDevices) {
    warnings.push(
      `Dispositivo de hardware ausente en CH ${md.channelNumber}: "${md.deviceLabel}" (Entrada física ${md.physicalChannel}). Asignación preservada.`
    );
  }

  return {
    inspection: {
      ok: missingAudioTracks.length === 0 && missingDevices.length === 0,
      manifest: {
        ...manifest,
        sampleRate,
        session: normalizedSession,
        audioRoutingSnapshot: routingSnapshot,
      },
      missingAudioTracks,
      missingDevices,
      warnings,
      availableBackups: (parsed.backups ?? []).map((b) => b.entry),
    },
    trackBuffers,
  };
}

// =============================================================================
// IndexedDB / Memory Fallback Store for Recent Projects & Deduplicated Backups
// =============================================================================

export interface StoredLocalProjectRecord {
  projectId: string;
  name: string;
  machineId: MachineId;
  sampleRate: SessionSampleRate;
  updatedAtIso: string;
  bundle: PortableCaseProjectBundle;
  backups: Array<{
    entry: ProjectBackupEntry;
    bundle: PortableCaseProjectBundle;
  }>;
}

const PROJECTS_DB_NAME = 'case_projects_v1';
const PROJECTS_DB_VERSION = 1;
const STORE_PROJECTS = 'projects';

const memoryProjectsFallback = new Map<string, StoredLocalProjectRecord>();
let cachedProjectsDbPromise: Promise<IDBDatabase> | null = null;

function openProjectsDb(): Promise<IDBDatabase> {
  if (cachedProjectsDbPromise) return cachedProjectsDbPromise;
  cachedProjectsDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(PROJECTS_DB_NAME, PROJECTS_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'projectId' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedProjectsDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedProjectsDbPromise = null;
      reject(req.error);
    };
  });
  return cachedProjectsDbPromise;
}

export async function saveLocalProjectRecord(
  payload: SaveProjectPayload
): Promise<{
  record: StoredLocalProjectRecord;
  backupCreated: boolean;
  skippedDuplicateBackup: boolean;
}> {
  const { manifest, wavFiles } = await buildProjectSaveArtifactsAsync(
    {
      ...payload,
      storageMode: 'indexeddb',
    },
    { shouldCancel: payload.shouldAbort }
  );
  const bundle = await serializePortableProjectBundleAsync(
    manifest,
    wavFiles,
    payload.incrementalCache,
    { shouldCancel: payload.shouldAbort }
  );
  if (payload.shouldAbort?.()) {
    throw new ProjectSaveDeferredError();
  }
  const existing = await getLocalProjectRecord(payload.projectId);
  const backups = existing ? [...existing.backups] : [];
  const lastBackupHash = backups.length > 0 ? backups[backups.length - 1].entry.contentHash : undefined;

  let backupCreated = false;
  let skippedDuplicateBackup = false;
  if (payload.createBackup) {
    if (lastBackupHash && lastBackupHash === manifest.contentHash) {
      skippedDuplicateBackup = true;
      if (lastBackupHash) {
        manifest.lastBackupContentHash = lastBackupHash;
      }
    } else {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const id = `bkp-${stamp}-${manifest.contentHash.slice(0, 6)}`;
      manifest.lastBackupId = id;
      manifest.lastBackupContentHash = manifest.contentHash;
      const bkpEntry: ProjectBackupEntry = {
        id,
        relativePath: `Backups/${id}.caseproj.json`,
        createdAtIso: manifest.updatedAtIso,
        contentHash: manifest.contentHash,
        sampleRate: manifest.sampleRate,
      };
      backups.push({
        entry: bkpEntry,
        bundle: {
          packageType: 'case-portable-project',
          schemaVersion: 1,
          manifest,
          audioWavBase64: bundle.audioWavBase64,
        },
      });
      // Keep bounded backup history (latest 20 snapshots)
      if (backups.length > 20) {
        backups.splice(0, backups.length - 20);
      }
      backupCreated = true;
    }
  }

  if (payload.incrementalCache) {
    if (manifest.lastBackupId) {
      payload.incrementalCache.lastBackupId = manifest.lastBackupId;
    }
    if (manifest.lastBackupContentHash) {
      payload.incrementalCache.lastBackupContentHash = manifest.lastBackupContentHash;
    }
  }

  const record: StoredLocalProjectRecord = {
    projectId: manifest.projectId,
    name: manifest.name,
    machineId: manifest.machineId,
    sampleRate: manifest.sampleRate,
    updatedAtIso: manifest.updatedAtIso,
    bundle,
    backups,
  };

  if (typeof indexedDB === 'undefined') {
    memoryProjectsFallback.set(record.projectId, record);
    return { record, backupCreated, skippedDuplicateBackup };
  }

  const db = await openProjectsDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return { record, backupCreated, skippedDuplicateBackup };
}

export async function getLocalProjectRecord(
  projectId: string
): Promise<StoredLocalProjectRecord | null> {
  if (typeof indexedDB === 'undefined') {
    return memoryProjectsFallback.get(projectId) ?? null;
  }
  const db = await openProjectsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).get(projectId);
    req.onsuccess = () => resolve((req.result as StoredLocalProjectRecord | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function listLocalProjectRecords(): Promise<StoredLocalProjectRecord[]> {
  if (typeof indexedDB === 'undefined') {
    return Array.from(memoryProjectsFallback.values()).sort((a, b) =>
      b.updatedAtIso.localeCompare(a.updatedAtIso)
    );
  }
  const db = await openProjectsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).getAll();
    req.onsuccess = () => {
      const list = (req.result as StoredLocalProjectRecord[]) || [];
      list.sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteLocalProjectRecord(projectId: string): Promise<void> {
  if (typeof indexedDB === 'undefined') {
    memoryProjectsFallback.delete(projectId);
    return;
  }
  const db = await openProjectsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).delete(projectId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface AutosaveSaveRequestOptions {
  createBackup?: boolean;
  pickDirectoryIfUnlinked?: boolean;
  reason?: 'manual' | 'autosave' | 'lifecycle';
}

export interface AutosaveCoordinatorStatus {
  dirty: boolean;
  inFlight: boolean;
  queued: boolean;
  deferredWhileBusy: boolean;
  projectEpoch: number;
  mutationRevision: number;
  savedRevision: number;
  completedSaveCount: number;
  queuedCoalescedCount: number;
}

export class ProjectAutosaveCoordinator {
  private dirty = false;
  private deferredWhileBusy = false;
  private projectEpoch = 0;
  private mutationRevision = 0;
  private savedRevision = 0;
  private activeRun: Promise<void> | null = null;
  private pendingOptions: AutosaveSaveRequestOptions | null = null;
  private completedSaveCount = 0;
  private queuedCoalescedCount = 0;

  public readonly incrementalCache = new ProjectSaveIncrementalCache();

  public resetForProject(projectId?: string, initialDirty = false): number {
    this.projectEpoch += 1;
    this.mutationRevision = 0;
    this.savedRevision = 0;
    this.dirty = initialDirty;
    this.deferredWhileBusy = false;
    this.pendingOptions = null;
    this.incrementalCache.reset(projectId);
    return this.projectEpoch;
  }

  public markDirty(): number {
    this.mutationRevision += 1;
    this.dirty = true;
    return this.mutationRevision;
  }

  public isDirty(): boolean {
    return this.dirty;
  }

  public isSaving(): boolean {
    return this.activeRun !== null;
  }

  public hasDeferredAutosave(): boolean {
    return this.deferredWhileBusy && this.dirty;
  }

  public clearDeferredAutosave(): void {
    this.deferredWhileBusy = false;
  }

  public getStatus(): AutosaveCoordinatorStatus {
    return {
      dirty: this.dirty,
      inFlight: this.activeRun !== null,
      queued: this.pendingOptions !== null,
      deferredWhileBusy: this.deferredWhileBusy,
      projectEpoch: this.projectEpoch,
      mutationRevision: this.mutationRevision,
      savedRevision: this.savedRevision,
      completedSaveCount: this.completedSaveCount,
      queuedCoalescedCount: this.queuedCoalescedCount,
    };
  }

  /**
   * Executes saves single-flight (never concurrently) so overlapping autosaves
   * cannot corrupt writes or overwrite newer changes with stale snapshots.
   */
  public async requestSave(
    performSave: (context: {
      epoch: number;
      capturedRevision: number;
      options: AutosaveSaveRequestOptions;
      incrementalCache: ProjectSaveIncrementalCache;
      isCurrentEpoch: () => boolean;
    }) => Promise<void>,
    options: AutosaveSaveRequestOptions = {},
    shouldDeferTrailing?: () => boolean
  ): Promise<void> {
    if (options.reason === 'autosave' && shouldDeferTrailing?.()) {
      if (this.dirty) {
        this.deferredWhileBusy = true;
      }
      return this.activeRun ?? undefined;
    }

    if (this.activeRun) {
      if (this.pendingOptions) {
        this.queuedCoalescedCount += 1;
        this.pendingOptions = {
          createBackup:
            Boolean(this.pendingOptions.createBackup) || Boolean(options.createBackup),
          pickDirectoryIfUnlinked:
            Boolean(this.pendingOptions.pickDirectoryIfUnlinked) ||
            Boolean(options.pickDirectoryIfUnlinked),
          reason:
            options.reason === 'manual' || this.pendingOptions.reason === 'manual'
              ? 'manual'
              : options.reason ?? this.pendingOptions.reason,
        };
      } else {
        this.pendingOptions = { ...options };
      }
      return this.activeRun;
    }

    const runLoop = async (initialOptions: AutosaveSaveRequestOptions) => {
      let nextOptions: AutosaveSaveRequestOptions | null = initialOptions;
      let firstError: unknown = null;

      while (nextOptions) {
        const currentOpts = nextOptions;
        nextOptions = null;

        if (currentOpts.reason === 'autosave' && shouldDeferTrailing?.()) {
          if (this.dirty) {
            this.deferredWhileBusy = true;
          }
          break;
        }

        const capturedEpoch = this.projectEpoch;
        const capturedRevision = this.mutationRevision;

        try {
          await performSave({
            epoch: capturedEpoch,
            capturedRevision,
            options: currentOpts,
            incrementalCache: this.incrementalCache,
            isCurrentEpoch: () => this.projectEpoch === capturedEpoch,
          });

          if (this.projectEpoch === capturedEpoch) {
            this.completedSaveCount += 1;
            if (this.mutationRevision === capturedRevision) {
              this.savedRevision = capturedRevision;
              this.dirty = false;
              this.deferredWhileBusy = false;
            } else {
              // Mutations happened while the async save was in flight.
              this.dirty = true;
              if (!this.pendingOptions) {
                if (shouldDeferTrailing?.() && (currentOpts.reason ?? 'autosave') === 'autosave') {
                  this.deferredWhileBusy = true;
                } else {
                  this.pendingOptions = {
                    createBackup: Boolean(currentOpts.createBackup),
                    pickDirectoryIfUnlinked: false,
                    reason: currentOpts.reason ?? 'autosave',
                  };
                }
              }
            }
          }
        } catch (err) {
          if (err instanceof ProjectSaveDeferredError) {
            if (this.projectEpoch === capturedEpoch) {
              this.dirty = true;
              this.deferredWhileBusy = true;
            }
          } else if (this.projectEpoch === capturedEpoch) {
            this.dirty = true;
            if (!firstError) firstError = err;
          }
        }

        if (this.pendingOptions) {
          if (
            shouldDeferTrailing &&
            shouldDeferTrailing() &&
            this.pendingOptions.reason === 'autosave'
          ) {
            this.pendingOptions = null;
            if (this.dirty) {
              this.deferredWhileBusy = true;
            }
          } else {
            nextOptions = this.pendingOptions;
            this.pendingOptions = null;
          }
        }
      }

      if (firstError) {
        throw firstError;
      }
    };

    const runPromise = runLoop(options).finally(() => {
      if (this.activeRun === runPromise) {
        this.activeRun = null;
      }
    });
    this.activeRun = runPromise;
    return runPromise;
  }
}
