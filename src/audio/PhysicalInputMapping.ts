import type {
  AudioInterfaceConfidence,
  AudioInterfaceProfile,
} from './AudioInterfaceRegistry';
import { MAX_PHYSICAL_AUDIO_CHANNELS } from './AudioStandard';

export type PhysicalChannelMappingSource =
  | 'identity'
  | 'profile-default'
  | 'calibrated'
  | 'manual';

export interface PhysicalChannelMappingEntry {
  deviceSignature: string;
  source: PhysicalChannelMappingSource;
  /** Maps 1-based physical input number (1..N) -> 0-based MediaStream channel index (0..N-1). */
  channelMap: Record<number, number>;
  verified: boolean;
  updatedAt?: string;
}

export type PhysicalChannelCalibrationMap = Record<string, PhysicalChannelMappingEntry>;

export const PHYSICAL_CHANNEL_MAPPING_STORAGE_KEY =
  'case.audio.physicalChannelMapping.v1';

export interface SeparatedChannelRouteResolution {
  deviceIdentity: {
    configuredDeviceId: string;
    effectiveDeviceId: string;
    deviceSignature: string;
    profileId: string | null;
    profileName: string | null;
    confidence: AudioInterfaceConfidence;
  };
  /** 1-based logical input selected on the C.A.S.E. channel strip selector. */
  userSelectedLogicalInput: number;
  /** Physical jack identity on the hardware interface. */
  physicalInputIdentity: {
    physicalInputNumber: number;
    role: string;
    label: string;
    shortLabel: string;
  };
  /** Actual 0-based channel index delivered by MediaStream / OS driver, or null if absent. */
  mediaStreamChannelIndex: number | null;
  /** Web Audio ChannelSplitterNode output index wired to slotInputGain, or null if unavailable. */
  splitterOutputIndex: number | null;
  /** Target C.A.S.E. channel strip & ChannelMergerNode input. */
  caseChannelDestination: {
    channelIndex: number;
    channelNumber: number;
    mergerInputIndex: number;
  };
  mappingSource: PhysicalChannelMappingSource;
  mappingSwapped: boolean;
  streamChannelCount: number;
  unavailableReason:
    | 'no-stream'
    | 'mono-stream-no-second-channel'
    | 'exceeds-stream-channels'
    | null;
}

function getSafeStorage(): Storage | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access errors in sandboxed iframes/workers
  }
  return null;
}

export function sanitizePhysicalChannelMap(
  rawMap: Readonly<Record<number, number>> | undefined | null,
  maxChannels: number = MAX_PHYSICAL_AUDIO_CHANNELS
): Record<number, number> {
  const result: Record<number, number> = {};
  if (!rawMap || typeof rawMap !== 'object') return result;
  const limit = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(maxChannels)));
  const usedTargets = new Set<number>();

  for (const [kStr, vRaw] of Object.entries(rawMap)) {
    const phys = Number(kStr);
    const streamIdx = Number(vRaw);
    if (
      Number.isInteger(phys) &&
      phys >= 1 &&
      phys <= limit &&
      Number.isInteger(streamIdx) &&
      streamIdx >= 0 &&
      streamIdx < limit &&
      !usedTargets.has(streamIdx)
    ) {
      result[phys] = streamIdx;
      usedTargets.add(streamIdx);
    }
  }
  return result;
}

export function createIdentityPhysicalChannelMap(
  channelCount: number
): Record<number, number> {
  const count = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(channelCount || 2)));
  const map: Record<number, number> = {};
  for (let i = 1; i <= count; i++) {
    map[i] = i - 1;
  }
  return map;
}

export function createSwappedStereoPhysicalChannelMap(
  channelCount = 2
): Record<number, number> {
  const count = Math.max(2, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(channelCount || 2)));
  const map = createIdentityPhysicalChannelMap(count);
  map[1] = 1;
  map[2] = 0;
  return map;
}

export function isPhysicalChannelMapSwapped(
  channelMap: Readonly<Record<number, number>>
): boolean {
  for (const [physStr, streamIdx] of Object.entries(channelMap)) {
    const phys = Number(physStr);
    if (Number.isInteger(phys) && streamIdx !== phys - 1) {
      return true;
    }
  }
  return false;
}

export function loadPhysicalChannelMappings(
  storage: Storage | null = getSafeStorage()
): PhysicalChannelCalibrationMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(PHYSICAL_CHANNEL_MAPPING_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: PhysicalChannelCalibrationMap = {};
    for (const [sig, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!sig || !val || typeof val !== 'object' || Array.isArray(val)) continue;
      const rec = val as Record<string, unknown>;
      const cleanMap = sanitizePhysicalChannelMap(
        rec.channelMap as Record<number, number> | undefined
      );
      if (Object.keys(cleanMap).length === 0) continue;
      const source: PhysicalChannelMappingSource =
        rec.source === 'calibrated' ||
        rec.source === 'manual' ||
        rec.source === 'profile-default'
          ? rec.source
          : 'manual';
      out[sig] = {
        deviceSignature: sig,
        source,
        channelMap: cleanMap,
        verified: Boolean(rec.verified),
        ...(typeof rec.updatedAt === 'string' ? { updatedAt: rec.updatedAt } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function persistPhysicalChannelMappings(
  mappings: PhysicalChannelCalibrationMap,
  storage: Storage | null = getSafeStorage()
): void {
  if (!storage) return;
  try {
    if (Object.keys(mappings).length === 0) {
      storage.removeItem(PHYSICAL_CHANNEL_MAPPING_STORAGE_KEY);
    } else {
      storage.setItem(PHYSICAL_CHANNEL_MAPPING_STORAGE_KEY, JSON.stringify(mappings));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getEffectivePhysicalChannelMap(args: {
  deviceSignature: string;
  profile?: AudioInterfaceProfile | null;
  configuredMappings?: PhysicalChannelCalibrationMap;
  channelCount?: number;
}): {
  channelMap: Record<number, number>;
  source: PhysicalChannelMappingSource;
  verified: boolean;
  swapped: boolean;
} {
  const count = Math.max(
    1,
    Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(args.channelCount ?? args.profile?.expectedInputChannels ?? 2))
  );
  const stored = args.configuredMappings?.[args.deviceSignature];
  const base = createIdentityPhysicalChannelMap(count);

  if (stored && Object.keys(stored.channelMap).length > 0) {
    const merged: Record<number, number> = { ...base };
    const cleanStored = sanitizePhysicalChannelMap(stored.channelMap, count);
    // Keep one-to-one bijection when merging stored map entries into [1..count]
    if (count === 1) {
      return {
        channelMap: { 1: 0 },
        source: stored.source,
        verified: stored.verified,
        swapped: false,
      };
    }
    for (const [kStr, v] of Object.entries(cleanStored)) {
      const k = Number(kStr);
      if (k >= 1 && k <= count && v >= 0 && v < count) {
        merged[k] = v;
      }
    }
    return {
      channelMap: merged,
      source: stored.source,
      verified: stored.verified,
      swapped: isPhysicalChannelMapSwapped(merged),
    };
  }

  const profileMap = args.profile?.defaultChannelMap;
  if (profileMap && count >= 2) {
    const merged: Record<number, number> = { ...base };
    const cleanProf = sanitizePhysicalChannelMap(profileMap, count);
    for (const [kStr, v] of Object.entries(cleanProf)) {
      const k = Number(kStr);
      if (k >= 1 && k <= count && v >= 0 && v < count) {
        merged[k] = v;
      }
    }
    return {
      channelMap: merged,
      source: 'profile-default',
      verified: false,
      swapped: isPhysicalChannelMapSwapped(merged),
    };
  }

  return {
    channelMap: base,
    source: 'identity',
    verified: false,
    swapped: false,
  };
}

export function resolveSeparatedPhysicalRoute(args: {
  channelIndex: number;
  configuredDeviceId: string;
  effectiveDeviceId: string;
  deviceSignature: string;
  profile: AudioInterfaceProfile | null;
  profileName: string | null;
  confidence: AudioInterfaceConfidence;
  userSelectedLogicalInput: number;
  physicalInputLabel: string;
  physicalInputShortLabel: string;
  physicalInputRole?: string;
  streamChannelCount: number;
  hasLiveStream: boolean;
  splitterNumberOfOutputs: number | null;
  configuredMappings?: PhysicalChannelCalibrationMap;
  isVirtual?: boolean;
}): SeparatedChannelRouteResolution {
  const logicalInput = Math.max(
    1,
    Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(args.userSelectedLogicalInput || 1))
  );
  const channelNumber = args.channelIndex + 1;

  if (args.isVirtual) {
    return {
      deviceIdentity: {
        configuredDeviceId: args.configuredDeviceId,
        effectiveDeviceId: 'test-synth',
        deviceSignature: 'virtual:test-synth',
        profileId: null,
        profileName: 'Sinte de prueba interno',
        confidence: 'high',
      },
      userSelectedLogicalInput: 1,
      physicalInputIdentity: {
        physicalInputNumber: 1,
        role: 'Virtual',
        label: 'Sinte interno',
        shortLabel: 'SINTE',
      },
      mediaStreamChannelIndex: 0,
      splitterOutputIndex: null,
      caseChannelDestination: {
        channelIndex: args.channelIndex,
        channelNumber,
        mergerInputIndex: args.channelIndex,
      },
      mappingSource: 'identity',
      mappingSwapped: false,
      streamChannelCount: 1,
      unavailableReason: args.hasLiveStream ? null : 'no-stream',
    };
  }

  const resolvedMap = getEffectivePhysicalChannelMap({
    deviceSignature: args.deviceSignature,
    profile: args.profile,
    configuredMappings: args.configuredMappings,
    channelCount: Math.max(args.streamChannelCount || 0, args.profile?.expectedInputChannels ?? 2),
  });

  let mediaStreamChannelIndex: number | null = null;
  let splitterOutputIndex: number | null = null;
  let unavailableReason: SeparatedChannelRouteResolution['unavailableReason'] = null;

  if (!args.hasLiveStream || args.streamChannelCount <= 0) {
    unavailableReason = 'no-stream';
  } else if (args.streamChannelCount === 1 && logicalInput > 1) {
    // Strictly NEVER simulate or invent a second channel when hardware/OS only delivered 1 stream channel
    unavailableReason = 'mono-stream-no-second-channel';
  } else if (logicalInput > args.streamChannelCount) {
    unavailableReason = 'exceeds-stream-channels';
  } else {
    const mappedIdx = resolvedMap.channelMap[logicalInput] ?? (logicalInput - 1);
    if (mappedIdx >= 0 && mappedIdx < args.streamChannelCount) {
      mediaStreamChannelIndex = mappedIdx;
      if (args.splitterNumberOfOutputs !== null && args.splitterNumberOfOutputs > 0) {
        splitterOutputIndex = Math.min(
          args.splitterNumberOfOutputs - 1,
          mediaStreamChannelIndex
        );
      }
    } else {
      unavailableReason = 'exceeds-stream-channels';
    }
  }

  return {
    deviceIdentity: {
      configuredDeviceId: args.configuredDeviceId,
      effectiveDeviceId: args.effectiveDeviceId,
      deviceSignature: args.deviceSignature,
      profileId: args.profile?.id ?? null,
      profileName: args.profileName,
      confidence: args.confidence,
    },
    userSelectedLogicalInput: logicalInput,
    physicalInputIdentity: {
      physicalInputNumber: logicalInput,
      role: args.physicalInputRole ?? `Entrada ${logicalInput}`,
      label: args.physicalInputLabel,
      shortLabel: args.physicalInputShortLabel,
    },
    mediaStreamChannelIndex,
    splitterOutputIndex,
    caseChannelDestination: {
      channelIndex: args.channelIndex,
      channelNumber,
      mergerInputIndex: args.channelIndex,
    },
    mappingSource: resolvedMap.source,
    mappingSwapped: resolvedMap.swapped,
    streamChannelCount: args.streamChannelCount,
    unavailableReason,
  };
}
