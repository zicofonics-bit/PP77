import { MAX_PHYSICAL_AUDIO_CHANNELS } from './AudioStandard';

export type AudioInterfaceConfidence = 'high' | 'medium' | 'generic';

export interface PhysicalInputDescriptor {
  inputChannel: number;
  webAudioChannelIndex: number;
  label: string;
  shortLabel: string;
  defaultLabel?: string;
  customLabel?: string;
  inputRole?: string;
}

export interface AudioInterfaceMatchContext {
  deviceId: string;
  rawLabel: string;
  sanitizedLabel: string;
  cleanDeviceName: string;
  groupId?: string;
  channelCount: number;
  isDefaultAlias: boolean;
}

export interface AudioInterfaceProfile {
  readonly id: string;
  readonly manufacturer: string;
  readonly model: string;
  readonly displayName: string;
  readonly expectedInputChannels?: number;
  /** Optional default physical input (1-based) -> MediaStream channel index (0-based) map. */
  readonly defaultChannelMap?: Readonly<Record<number, number>>;
  match: (ctx: AudioInterfaceMatchContext) => {
    matched: boolean;
    confidence: AudioInterfaceConfidence;
  };
  resolveInputDescriptor: (args: {
    inputChannel: number;
    totalChannels: number;
    cleanDeviceName: string;
  }) => {
    label: string;
    shortLabel: string;
    inputRole?: string;
  };
}

export type CustomInputLabelsMap = Record<string, Record<number, string>>;

export const CUSTOM_INPUT_LABELS_STORAGE_KEY = 'case.audio.customInputLabels.v1';

/**
 * Removes numeric endpoint prefixes injected by Windows WASAPI / Chromium
 * (e.g. "2- PreSonus AudioBox GO", "Predeterminada - 2- PreSonus AudioBox GO",
 * "Línea (2- PreSonus AudioBox GO)") without altering model specs such as "(2-In / 2-Out)".
 */
export function sanitizeAudioDeviceLabel(rawLabel: string): string {
  let cleaned = (rawLabel ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  cleaned = cleaned.replace(/^\d+\s*[-–.:]\s+(?=\S)/, '');
  cleaned = cleaned.replace(
    /^((?:predeterminad[ao]|default|comunicaciones|communications)\s*[-–:]\s*)\d+\s*[-–.:]\s+(?=\S)/i,
    '$1'
  );
  cleaned = cleaned.replace(/(\(\s*)\d+\s*[-–.:]\s+(?=\S)/g, '$1');

  return cleaned.replace(/\s+/g, ' ').trim();
}

/**
 * Extracts a concise, human-friendly hardware model/device name from OS-wrapped
 * Web Audio endpoint labels (e.g. "Predeterminada - Línea (PreSonus AudioBox GO)").
 */
export function extractCleanDeviceDisplayName(
  rawLabel: string,
  deviceId?: string
): string {
  let s = sanitizeAudioDeviceLabel(rawLabel);
  if (!s) {
    if (deviceId === 'default') return 'Placa predeterminada';
    if (deviceId === 'communications') return 'Comunicaciones';
    return 'Dispositivo de audio';
  }

  s = s.replace(
    /^(?:predeterminad[ao]|default|comunicaciones|communications)\s*[-–:]\s*/i,
    ''
  ).trim();

  // Unwrap Windows endpoint role wrappers such as "Micrófono (Device Name)" or "Line (Device Name)"
  const roleWrapMatch = s.match(
    /^(?:micr[oó]fono|microphone|mic|l[ií]nea|line(?:\s+in)?|entrada(?:\s+de\s+audio)?|input|audio\s+in|analog\s+in|instrument|hi-?z)\s*\((.+)\)$/i
  );
  if (roleWrapMatch && roleWrapMatch[1]?.trim()) {
    s = sanitizeAudioDeviceLabel(roleWrapMatch[1].trim());
  }

  return s || 'Dispositivo de audio';
}

/**
 * Normalizes a label into significant comparison tokens so Windows endpoints such as
 * "Predeterminada - Micrófono (PreSonus AudioBox GO)" and "2- PreSonus AudioBox GO (2-In / 2-Out)"
 * can be matched safely across default alias vs direct hardware endpoint.
 */
export function extractComparableDeviceTokens(rawLabel: string): string[] {
  const clean = extractCleanDeviceDisplayName(rawLabel)
    .toLowerCase()
    .replace(/\(\s*\d+\s*-\s*in\s*\/\s*\d+\s*-\s*out\s*\)/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!clean) return [];
  const stopWords = new Set([
    'usb',
    'audio',
    'in',
    'out',
    'input',
    'entrada',
    'line',
    'linea',
    'mic',
    'microfono',
    'microphone',
    'device',
    'dispositivo',
    'predeterminada',
    'predeterminado',
    'default',
    'communications',
    'comunicaciones',
    'stereo',
    'mono',
  ]);
  return clean.split(/\s+/).filter((tok) => tok.length > 0 && !stopWords.has(tok));
}

const PRESONUS_AUDIOBOX_GO_PROFILE: AudioInterfaceProfile = {
  id: 'presonus-audiobox-go',
  manufacturer: 'PreSonus',
  model: 'AudioBox GO',
  displayName: 'PreSonus AudioBox GO',
  expectedInputChannels: 2,
  match(ctx) {
    const combined = `${ctx.rawLabel} ${ctx.sanitizedLabel} ${ctx.cleanDeviceName}`.toLowerCase();
    if (!combined.trim()) {
      return { matched: false, confidence: 'generic' };
    }

    // Explicitly exclude other PreSonus interfaces (never treat arbitrary PreSonus as AudioBox GO)
    const excludedOtherModels =
      /\baudiobox\s*(?:usb|96|ione|itwo|22vsl|44vsl|1818vsl)\b|\bstudio\s*\d+c?\b|\brevelator\b|\bquantum\b/i;
    if (excludedOtherModels.test(combined)) {
      return { matched: false, confidence: 'generic' };
    }

    const hasAudioBoxGo = /\baudiobox[\s_-]*go\b/i.test(combined);
    if (!hasAudioBoxGo) {
      return { matched: false, confidence: 'generic' };
    }

    const hasPresonusBrand = /\bpresonus\b/i.test(combined);
    if (hasPresonusBrand && !ctx.isDefaultAlias) {
      return { matched: true, confidence: 'high' };
    }
    return { matched: true, confidence: 'medium' };
  },
  resolveInputDescriptor({ inputChannel }) {
    if (inputChannel === 1) {
      return {
        label: '1 AudioBox GO - Mic/Line',
        shortLabel: '1 GO Mic/Line',
        inputRole: 'Mic/Line',
      };
    }
    if (inputChannel === 2) {
      return {
        label: '2 AudioBox GO - Line',
        shortLabel: '2 GO Line',
        inputRole: 'Line',
      };
    }
    return {
      label: `${inputChannel} AudioBox GO - Entrada ${inputChannel}`,
      shortLabel: `${inputChannel} GO In ${inputChannel}`,
      inputRole: `Entrada ${inputChannel}`,
    };
  },
};

export const AUDIO_INTERFACE_PROFILES: readonly AudioInterfaceProfile[] = [
  PRESONUS_AUDIOBOX_GO_PROFILE,
];

export function matchAudioInterfaceProfile(
  ctx: AudioInterfaceMatchContext
): {
  profile: AudioInterfaceProfile | null;
  confidence: AudioInterfaceConfidence;
} {
  for (const profile of AUDIO_INTERFACE_PROFILES) {
    const res = profile.match(ctx);
    if (res.matched) {
      return { profile, confidence: res.confidence };
    }
  }
  return { profile: null, confidence: 'generic' };
}

export function computeAudioDeviceSignature(args: {
  profile: AudioInterfaceProfile | null;
  cleanDeviceName: string;
  rawLabel: string;
  deviceId: string;
}): string {
  if (args.profile) {
    return `profile:${args.profile.id}`;
  }
  const hasRealLabel = (args.rawLabel ?? '').trim().length > 0;
  if (hasRealLabel && args.cleanDeviceName) {
    const norm = args.cleanDeviceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (norm.length > 0) {
      return `label:${norm}`;
    }
  }
  return `id:${args.deviceId || 'default'}`;
}

export function buildPhysicalInputDescriptors(
  channelCount: number,
  isVirtual = false,
  options?: {
    profile?: AudioInterfaceProfile | null;
    cleanDeviceName?: string;
    customLabels?: Readonly<Record<number, string>> | null;
    useGenericNumberedNames?: boolean;
    physicalChannelMap?: Readonly<Record<number, number>> | null;
  }
): PhysicalInputDescriptor[] {
  if (isVirtual) {
    return [
      {
        inputChannel: 1,
        webAudioChannelIndex: 0,
        label: 'Sinte interno',
        shortLabel: 'SINTE',
        defaultLabel: 'Sinte interno',
      },
    ];
  }

  const count = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(channelCount || 2)));
  const descriptors: PhysicalInputDescriptor[] = [];
  const profile = options?.profile ?? null;
  const cleanName = (options?.cleanDeviceName ?? '').trim();
  const customLabels = options?.customLabels ?? null;
  const useGenericNames = Boolean(options?.useGenericNumberedNames);
  const channelMap = options?.physicalChannelMap ?? profile?.defaultChannelMap ?? null;

  for (let i = 1; i <= count; i++) {
    let defaultLabel: string;
    let shortLabel: string;
    let inputRole: string | undefined;

    if (profile) {
      const resolved = profile.resolveInputDescriptor({
        inputChannel: i,
        totalChannels: count,
        cleanDeviceName: cleanName || profile.displayName,
      });
      defaultLabel = resolved.label;
      shortLabel = resolved.shortLabel;
      inputRole = resolved.inputRole;
    } else if (useGenericNames || cleanName.length > 0) {
      const deviceTitle = cleanName || 'Dispositivo de audio';
      defaultLabel = `${i} ${deviceTitle} - Entrada ${i}`;
      shortLabel = `EF ${i}`;
      inputRole = `Entrada ${i}`;
    } else {
      defaultLabel = `Entrada física ${i}`;
      shortLabel = `EF ${i}`;
    }

    const rawCustom = customLabels?.[i];
    const trimmedCustom = typeof rawCustom === 'string' ? rawCustom.trim() : '';
    const mappedStreamIdx = channelMap?.[i];
    const resolvedStreamIdx =
      typeof mappedStreamIdx === 'number' &&
      Number.isInteger(mappedStreamIdx) &&
      mappedStreamIdx >= 0 &&
      mappedStreamIdx < count
        ? mappedStreamIdx
        : i - 1;

    descriptors.push({
      inputChannel: i,
      webAudioChannelIndex: resolvedStreamIdx,
      label: trimmedCustom || defaultLabel,
      shortLabel,
      defaultLabel,
      ...(trimmedCustom ? { customLabel: trimmedCustom } : {}),
      ...(inputRole ? { inputRole } : {}),
    });
  }

  return descriptors;
}

function getSafeBrowserStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access restriction inside sandboxed contexts
  }
  return null;
}

export function loadCustomInputLabels(
  storage: Storage | null = getSafeBrowserStorage()
): CustomInputLabelsMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(CUSTOM_INPUT_LABELS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: CustomInputLabelsMap = {};
    for (const [sig, chMap] of Object.entries(parsed as Record<string, unknown>)) {
      if (!sig || !chMap || typeof chMap !== 'object' || Array.isArray(chMap)) continue;
      const sanitizedChannels: Record<number, string> = {};
      for (const [chKey, val] of Object.entries(chMap as Record<string, unknown>)) {
        const chNum = Number(chKey);
        if (
          Number.isInteger(chNum) &&
          chNum >= 1 &&
          chNum <= MAX_PHYSICAL_AUDIO_CHANNELS &&
          typeof val === 'string' &&
          val.trim().length > 0
        ) {
          sanitizedChannels[chNum] = val.trim().slice(0, 64);
        }
      }
      if (Object.keys(sanitizedChannels).length > 0) {
        result[sig] = sanitizedChannels;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function persistCustomInputLabels(
  labels: CustomInputLabelsMap,
  storage: Storage | null = getSafeBrowserStorage()
): void {
  if (!storage) return;
  try {
    const hasEntries = Object.keys(labels).length > 0;
    if (!hasEntries) {
      storage.removeItem(CUSTOM_INPUT_LABELS_STORAGE_KEY);
    } else {
      storage.setItem(CUSTOM_INPUT_LABELS_STORAGE_KEY, JSON.stringify(labels));
    }
  } catch {
    // Ignore storage quota or security errors
  }
}

export function resolveDeviceInputCustomLabels(
  customLabelsMap: CustomInputLabelsMap,
  deviceSignature: string,
  deviceId?: string
): Record<number, string> {
  const byId = deviceId ? customLabelsMap[`id:${deviceId}`] : undefined;
  const bySig = customLabelsMap[deviceSignature];
  if (!byId && !bySig) return {};
  return {
    ...(byId ?? {}),
    ...(bySig ?? {}),
  };
}

export interface ResolvedAudioInputIdentity {
  profile: AudioInterfaceProfile | null;
  profileId: string | null;
  profileName: string | null;
  manufacturer: string | null;
  model: string | null;
  confidence: AudioInterfaceConfidence;
  sanitizedLabel: string;
  cleanDeviceName: string;
  deviceSignature: string;
  physicalInputs: PhysicalInputDescriptor[];
}

export function resolveAudioInputIdentity(args: {
  deviceId: string;
  rawLabel: string;
  groupId?: string;
  channelCount: number;
  isVirtual?: boolean;
  fallbackLabel?: string;
  customLabelsMap?: CustomInputLabelsMap;
  physicalChannelMap?: Readonly<Record<number, number>> | null;
}): ResolvedAudioInputIdentity {
  if (args.isVirtual) {
    return {
      profile: null,
      profileId: null,
      profileName: 'Sinte de prueba interno',
      manufacturer: 'C.A.S.E.',
      model: 'Test Synth',
      confidence: 'high',
      sanitizedLabel: 'Sinte de prueba interno',
      cleanDeviceName: 'Sinte de prueba interno',
      deviceSignature: 'virtual:test-synth',
      physicalInputs: buildPhysicalInputDescriptors(1, true),
    };
  }

  const isDefaultAlias = args.deviceId === 'default' || args.deviceId === 'communications';
  const sanitizedLabel = sanitizeAudioDeviceLabel(args.rawLabel);
  const cleanDeviceName = extractCleanDeviceDisplayName(args.rawLabel, args.deviceId);
  const { profile, confidence } = matchAudioInterfaceProfile({
    deviceId: args.deviceId,
    rawLabel: args.rawLabel,
    sanitizedLabel,
    cleanDeviceName,
    groupId: args.groupId,
    channelCount: args.channelCount,
    isDefaultAlias,
  });

  const deviceSignature = computeAudioDeviceSignature({
    profile,
    cleanDeviceName,
    rawLabel: args.rawLabel,
    deviceId: args.deviceId,
  });

  const customLabels = args.customLabelsMap
    ? resolveDeviceInputCustomLabels(args.customLabelsMap, deviceSignature, args.deviceId)
    : undefined;

  const physicalInputs = buildPhysicalInputDescriptors(args.channelCount, false, {
    profile,
    cleanDeviceName:
      args.rawLabel.trim().length > 0
        ? cleanDeviceName
        : args.deviceId === 'default'
          ? 'Placa predeterminada'
          : 'Dispositivo de audio',
    customLabels,
    useGenericNumberedNames: !profile,
    physicalChannelMap: args.physicalChannelMap,
  });

  return {
    profile,
    profileId: profile?.id ?? null,
    profileName: profile?.displayName ?? null,
    manufacturer: profile?.manufacturer ?? null,
    model: profile?.model ?? null,
    confidence,
    sanitizedLabel: sanitizedLabel || args.fallbackLabel || cleanDeviceName,
    cleanDeviceName,
    deviceSignature,
    physicalInputs,
  };
}
