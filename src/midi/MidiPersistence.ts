import type {
  CaseMidiCalibrationConfig,
  CaseMidiCcEncoding,
  CaseMidiDeviceProfile,
  CaseMidiMappingEntry,
  CaseMidiMessageType,
  CaseMidiPersistedConfig,
  CaseMidiTakeoverMode,
} from './MidiControllerBridge';

export const CASE_MIDI_STORAGE_KEY = 'case_midi_infrastructure_v1';

function clamp01(v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function sanitizeCalibration(raw: unknown): CaseMidiCalibrationConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const c = raw as Partial<CaseMidiCalibrationConfig>;
  const curve =
    c.curve === 'linear' ||
    c.curve === 'logarithmic' ||
    c.curve === 'exponential' ||
    c.curve === 'center-detent'
      ? c.curve
      : undefined;
  const takeoverMode =
    c.takeoverMode === 'immediate' || c.takeoverMode === 'pickup' ? c.takeoverMode : undefined;
  const resolution = c.resolution === '7bit' || c.resolution === '14bit' ? c.resolution : undefined;
  const out: {
    inputMin?: number;
    inputMax?: number;
    minNormalized?: number;
    maxNormalized?: number;
    centerDeadzone?: number;
    invert?: boolean;
    curve?: CaseMidiCalibrationConfig['curve'];
    takeoverMode?: CaseMidiTakeoverMode;
    resolution?: CaseMidiCalibrationConfig['resolution'];
    relativeStepScale?: number;
  } = {};

  if (typeof c.inputMin === 'number') out.inputMin = clamp01(c.inputMin, 0);
  if (typeof c.inputMax === 'number') out.inputMax = clamp01(c.inputMax, 1);
  if (typeof c.minNormalized === 'number') out.minNormalized = clamp01(c.minNormalized, 0);
  if (typeof c.maxNormalized === 'number') out.maxNormalized = clamp01(c.maxNormalized, 1);
  if (typeof c.centerDeadzone === 'number' && Number.isFinite(c.centerDeadzone)) {
    out.centerDeadzone = Math.max(0, Math.min(0.25, c.centerDeadzone));
  }
  if (typeof c.invert === 'boolean') out.invert = c.invert;
  if (curve) out.curve = curve;
  if (takeoverMode) out.takeoverMode = takeoverMode;
  if (resolution) out.resolution = resolution;
  if (
    typeof c.relativeStepScale === 'number' &&
    Number.isFinite(c.relativeStepScale) &&
    c.relativeStepScale > 0
  ) {
    out.relativeStepScale = Math.max(0.0005, Math.min(0.5, c.relativeStepScale));
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeMapping(raw: unknown): CaseMidiMappingEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<CaseMidiMappingEntry>;
  if (typeof m.id !== 'string' || !m.id || typeof m.target !== 'string' || !m.target) {
    return null;
  }
  const messageType: CaseMidiMessageType =
    m.messageType === 'note' || m.messageType === 'pitch-bend' ? m.messageType : 'cc';
  const ccEncoding: CaseMidiCcEncoding | undefined =
    m.ccEncoding === 'absolute' ||
    m.ccEncoding === 'relative-twos-comp' ||
    m.ccEncoding === 'relative-binary-offset' ||
    m.ccEncoding === 'relative-sign-bit'
      ? m.ccEncoding
      : undefined;
  const mode: CaseMidiMappingEntry['mode'] =
    m.mode === 'continuous' ||
    m.mode === 'toggle-on-high' ||
    m.mode === 'trigger-on-high' ||
    m.mode === 'momentary'
      ? m.mode
      : 'continuous';

  const ccNum = typeof m.cc === 'number' && Number.isFinite(m.cc) ? Math.max(0, Math.min(127, Math.round(m.cc))) : 0;
  const noteNum =
    typeof m.note === 'number' && Number.isFinite(m.note)
      ? Math.max(0, Math.min(127, Math.round(m.note)))
      : undefined;
  const ccLsb =
    typeof m.ccLsb === 'number' && Number.isFinite(m.ccLsb)
      ? Math.max(0, Math.min(127, Math.round(m.ccLsb)))
      : undefined;
  const channel =
    typeof m.channel === 'number' && Number.isFinite(m.channel)
      ? Math.max(0, Math.min(15, Math.round(m.channel)))
      : undefined;
  const calibration = sanitizeCalibration(m.calibration);

  return {
    id: m.id,
    cc: ccNum,
    ...(ccLsb !== undefined ? { ccLsb } : {}),
    ...(noteNum !== undefined ? { note: noteNum } : {}),
    messageType,
    ...(ccEncoding ? { ccEncoding } : {}),
    ...(channel !== undefined ? { channel } : {}),
    target: m.target,
    label: typeof m.label === 'string' && m.label ? m.label : m.target,
    mode,
    ...(calibration ? { calibration } : {}),
    ...(typeof m.feedbackEnabled === 'boolean' ? { feedbackEnabled: m.feedbackEnabled } : {}),
  };
}

function sanitizeProfile(raw: unknown): CaseMidiDeviceProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<CaseMidiDeviceProfile>;
  if (typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || !p.name) {
    return null;
  }
  if (!Array.isArray(p.mappings)) return null;
  const mappings = p.mappings.map(sanitizeMapping).filter((x): x is CaseMidiMappingEntry => x !== null);
  return {
    id: p.id,
    name: p.name,
    ...(typeof p.manufacturerPattern === 'string' ? { manufacturerPattern: p.manufacturerPattern } : {}),
    ...(typeof p.deviceNamePattern === 'string' ? { deviceNamePattern: p.deviceNamePattern } : {}),
    ...(typeof p.bankSize === 'number' && Number.isFinite(p.bankSize)
      ? { bankSize: Math.max(1, Math.min(16, Math.round(p.bankSize))) }
      : {}),
    ...(typeof p.supportsFeedback === 'boolean' ? { supportsFeedback: p.supportsFeedback } : {}),
    ...(p.capabilities && typeof p.capabilities === 'object' ? { capabilities: { ...p.capabilities } } : {}),
    ...(typeof p.description === 'string' ? { description: p.description } : {}),
    mappings,
  };
}

export function sanitizeMidiPersistedConfig(raw: unknown): CaseMidiPersistedConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Partial<CaseMidiPersistedConfig>;
  if (src.version !== 1) return null;

  const profiles = Array.isArray(src.profiles)
    ? src.profiles.map(sanitizeProfile).filter((p): p is CaseMidiDeviceProfile => p !== null)
    : [];
  const mappings = Array.isArray(src.mappings)
    ? src.mappings.map(sanitizeMapping).filter((m): m is CaseMidiMappingEntry => m !== null)
    : [];

  const selectedInputId =
    src.selectedInputId === null || src.selectedInputId === 'all' || typeof src.selectedInputId === 'string'
      ? src.selectedInputId
      : 'all';
  const selectedOutputId =
    src.selectedOutputId === null || src.selectedOutputId === 'all' || typeof src.selectedOutputId === 'string'
      ? src.selectedOutputId
      : 'all';

  return {
    version: 1,
    activeProfileId:
      typeof src.activeProfileId === 'string' && src.activeProfileId
        ? src.activeProfileId
        : 'portastudio-classic-cc',
    profiles,
    mappings,
    selectedInputId,
    selectedOutputId,
    preferredInputFingerprint:
      typeof src.preferredInputFingerprint === 'string' ? src.preferredInputFingerprint : null,
    preferredOutputFingerprint:
      typeof src.preferredOutputFingerprint === 'string' ? src.preferredOutputFingerprint : null,
    feedbackEnabled: typeof src.feedbackEnabled === 'boolean' ? src.feedbackEnabled : true,
    defaultTakeoverMode: src.defaultTakeoverMode === 'pickup' ? 'pickup' : 'immediate',
    bankSize:
      typeof src.bankSize === 'number' && Number.isFinite(src.bankSize)
        ? Math.max(1, Math.min(16, Math.round(src.bankSize)))
        : 6,
    autoMatchProfiles: typeof src.autoMatchProfiles === 'boolean' ? src.autoMatchProfiles : true,
    customMappingsModified: Boolean(src.customMappingsModified),
  };
}

export function saveMidiPersistedConfig(
  config: CaseMidiPersistedConfig,
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(CASE_MIDI_STORAGE_KEY, JSON.stringify(config));
    return true;
  } catch {
    return false;
  }
}

export function loadMidiPersistedConfig(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined
): CaseMidiPersistedConfig | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CASE_MIDI_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeMidiPersistedConfig(parsed);
  } catch {
    return null;
  }
}

export function clearMidiPersistedConfig(
  storage: Pick<Storage, 'removeItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined
): void {
  if (!storage) return;
  try {
    storage.removeItem(CASE_MIDI_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function serializeMidiConfigJson(config: CaseMidiPersistedConfig): string {
  return JSON.stringify(config, null, 2);
}

export function parseMidiConfigJson(jsonText: string): CaseMidiPersistedConfig | null {
  try {
    return sanitizeMidiPersistedConfig(JSON.parse(jsonText));
  } catch {
    return null;
  }
}

export type ParsedMidiJsonImport =
  | { kind: 'config'; config: CaseMidiPersistedConfig }
  | { kind: 'profile'; profile: CaseMidiDeviceProfile };

export function parseMidiProfileOrConfigJson(jsonText: string): ParsedMidiJsonImport | null {
  try {
    const parsed = JSON.parse(jsonText) as unknown;
    const config = sanitizeMidiPersistedConfig(parsed);
    if (config) {
      return { kind: 'config', config };
    }
    const profile = sanitizeProfile(parsed);
    if (profile) {
      return { kind: 'profile', profile };
    }
    return null;
  } catch {
    return null;
  }
}
