import { MAX_PHYSICAL_AUDIO_CHANNELS } from './AudioStandard';
import {
  type AudioInterfaceConfidence,
  type CustomInputLabelsMap,
  type PhysicalInputDescriptor,
  buildPhysicalInputDescriptors,
  extractCleanDeviceDisplayName,
  extractComparableDeviceTokens,
  matchAudioInterfaceProfile,
  resolveAudioInputIdentity,
  sanitizeAudioDeviceLabel,
} from './AudioInterfaceRegistry';
import {
  type PhysicalChannelCalibrationMap,
  type PhysicalChannelMappingSource,
  getEffectivePhysicalChannelMap,
} from './PhysicalInputMapping';

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
  rawLabel?: string;
  groupId?: string;
  channelCount: number;
  connected: boolean;
  isVirtual?: boolean;
  profileId?: string | null;
  profileName?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  confidence?: AudioInterfaceConfidence;
  deviceSignature?: string;
  physicalInputs?: PhysicalInputDescriptor[];
  physicalChannelMap?: Record<number, number>;
  physicalChannelMappingSource?: PhysicalChannelMappingSource;
  physicalChannelMappingSwapped?: boolean;
  physicalChannelMappingVerified?: boolean;
  aliasedDeviceIds?: string[];
}

export interface RawEnumeratedAudioDevice {
  deviceId: string;
  rawLabel: string;
  label: string;
  groupId?: string;
}

export interface OpenAudioStreamMetadata {
  deviceId: string;
  channelCount: number;
  trackLabel?: string;
  trackSettings?: Record<string, unknown> | null;
}

export interface ChannelInputSelectorOption {
  value: string;
  label: string;
  shortLabel: string;
  deviceId: string;
  inputChannel: number;
  disabled?: boolean;
  isVirtual?: boolean;
  isMissing?: boolean;
}

export interface ChannelInputSelectorModel {
  options: ChannelInputSelectorOption[];
  selectedValue: string;
  configuredDeviceId: string;
  activeDeviceId: string;
  activeInputChannel: number;
  activeDeviceInfo: AudioInputDeviceInfo | null;
  activePhysicalDescriptor: PhysicalInputDescriptor | null;
  isVirtual: boolean;
  isConnected: boolean;
  isMissingSavedSelection: boolean;
}

export function isCommunicationsAliasEntry(rawLabel: string, deviceId: string): boolean {
  if (deviceId === 'communications') return true;
  const sanitized = sanitizeAudioDeviceLabel(rawLabel).trim();
  if (!sanitized) return false;
  return /^(?:comunicaciones|communications)(?:\s*[-–:(]|$)/i.test(sanitized);
}

export function isDefaultAliasEntry(rawLabel: string, deviceId: string): boolean {
  if (deviceId === 'default') return true;
  const sanitized = sanitizeAudioDeviceLabel(rawLabel).trim();
  if (!sanitized) return false;
  return /^(?:predeterminad[ao]|default)(?:\s*[-–:(]|$)/i.test(sanitized);
}

function stripOsRolePrefix(rawLabel: string): string {
  return sanitizeAudioDeviceLabel(rawLabel)
    .replace(/^(?:predeterminad[ao]|default|comunicaciones|communications)\s*[-–:]\s*/i, '')
    .trim();
}

function extractExplicitChannelPairTag(rawLabel: string): string | null {
  const cleaned = sanitizeAudioDeviceLabel(rawLabel)
    .replace(/\(\s*\d+\s*-\s*in\s*\/\s*\d+\s*-\s*out\s*\)/gi, ' ')
    .trim();
  if (!cleaned) return null;
  const explicitMatch = cleaned.match(
    /(?:in(?:puts?)?|entradas?|ch(?:annels?)?|canales?|line|mic|analog)\s*([1-9]\d*\s*[-–\/]\s*[1-9]\d*)/i
  );
  if (explicitMatch?.[1]) {
    return explicitMatch[1].replace(/\s+/g, '').replace(/[–/]/g, '-');
  }
  const parenPairMatch = cleaned.match(/\(\s*([1-9]\d*\s*[-–]\s*[1-9]\d*)\s*\)/);
  if (parenPairMatch?.[1]) {
    return parenPairMatch[1].replace(/\s+/g, '').replace(/–/g, '-');
  }
  return null;
}

function isRoleWrappedEndpoint(rawLabel: string): boolean {
  const stripped = stripOsRolePrefix(rawLabel);
  return /^(?:micr[oó]fono|microphone|mic|l[ií]nea|line(?:\s+in)?|entrada(?:\s+de\s+audio)?|input|audio\s+in|analog\s+in|instrument|hi-?z)\s*\(/i.test(
    stripped
  );
}

function resolvePairTag(a: string, b: string): boolean {
  const pairA = extractExplicitChannelPairTag(a);
  const pairB = extractExplicitChannelPairTag(b);
  return Boolean(pairA && pairB && pairA !== pairB);
}

interface RawHardwareCandidate {
  deviceId: string;
  rawLabel: string;
  groupId?: string;
  trackSettingsDeviceId?: string;
  trackSettingsGroupId?: string;
  streamChannelCount?: number;
  lastKnownChannelCount?: number;
  profileId: string | null;
  cleanName: string;
  tokens: string[];
  hasOpenStream: boolean;
}

function buildHardwareCandidate(
  devId: string,
  rawLabel: string,
  groupId: string | undefined,
  stream: OpenAudioStreamMetadata | undefined,
  lastKnownChannelCount: number | undefined
): RawHardwareCandidate {
  const mergedRawLabel = rawLabel || stream?.trackLabel || '';
  const mergedGroupId =
    groupId && groupId.length > 0
      ? groupId
      : typeof stream?.trackSettings?.groupId === 'string' && stream.trackSettings.groupId.length > 0
        ? stream.trackSettings.groupId
        : undefined;
  const sanitized = sanitizeAudioDeviceLabel(mergedRawLabel);
  const cleanName = extractCleanDeviceDisplayName(mergedRawLabel, devId);
  const matched = matchAudioInterfaceProfile({
    deviceId: devId,
    rawLabel: mergedRawLabel,
    sanitizedLabel: sanitized,
    cleanDeviceName: cleanName,
    groupId: mergedGroupId,
    channelCount: stream?.channelCount ?? lastKnownChannelCount ?? 2,
    isDefaultAlias: isDefaultAliasEntry(mergedRawLabel, devId) || isCommunicationsAliasEntry(mergedRawLabel, devId),
  });
  return {
    deviceId: devId,
    rawLabel: mergedRawLabel,
    groupId: mergedGroupId,
    trackSettingsDeviceId:
      typeof stream?.trackSettings?.deviceId === 'string' && stream.trackSettings.deviceId.trim().length > 0
        ? stream.trackSettings.deviceId.trim()
        : undefined,
    trackSettingsGroupId:
      typeof stream?.trackSettings?.groupId === 'string' && stream.trackSettings.groupId.trim().length > 0
        ? stream.trackSettings.groupId.trim()
        : undefined,
    streamChannelCount: stream?.channelCount,
    lastKnownChannelCount,
    profileId: matched.profile?.id ?? null,
    cleanName,
    tokens: extractComparableDeviceTokens(mergedRawLabel),
    hasOpenStream: Boolean(stream),
  };
}

function candidateEffectiveGroupId(c: RawHardwareCandidate): string | undefined {
  return c.groupId || c.trackSettingsGroupId;
}

function scoreHardwareClusterRepresentative(c: RawHardwareCandidate): number {
  let score = 0;
  if (c.hasOpenStream) score += 1000;
  if ((c.streamChannelCount ?? c.lastKnownChannelCount ?? 0) >= 2) score += 500;
  if (!isRoleWrappedEndpoint(c.rawLabel) && !isDefaultAliasEntry(c.rawLabel, c.deviceId)) score += 200;
  if (c.profileId) score += 100;
  score += Math.min(32, c.streamChannelCount ?? c.lastKnownChannelCount ?? 0);
  if (c.rawLabel.trim().length > 0) score += 10;
  return score;
}

function tokensStronglyMatch(aTokens: readonly string[], bTokens: readonly string[]): boolean {
  if (aTokens.length === 0 || bTokens.length === 0) return false;
  const setB = new Set(bTokens);
  let overlap = 0;
  for (const tok of aTokens) {
    if (setB.has(tok)) overlap += 1;
  }
  const minLen = Math.min(aTokens.length, bTokens.length);
  return overlap >= minLen && (minLen >= 2 || (minLen === 1 && aTokens.length === bTokens.length));
}

function areSiblingHardwareEndpointsSamePhysicalInterface(
  a: RawHardwareCandidate,
  b: RawHardwareCandidate
): boolean {
  if (a.deviceId === b.deviceId) return true;

  if (a.trackSettingsDeviceId && a.trackSettingsDeviceId === b.deviceId) return true;
  if (b.trackSettingsDeviceId && b.trackSettingsDeviceId === a.deviceId) return true;

  const groupA = candidateEffectiveGroupId(a);
  const groupB = candidateEffectiveGroupId(b);
  // Strictly never collapse two endpoints into one solely by name when groupIds differ or are absent
  if (!groupA || !groupB || groupA !== groupB) {
    return false;
  }

  // Distinct stereo/channel pair endpoints on the same multi-in interface (e.g. "Inputs 1-2" vs "Inputs 3-4")
  if (resolvePairTag(a.rawLabel, b.rawLabel)) {
    return false;
  }

  if (a.profileId && b.profileId && a.profileId === b.profileId) {
    return true;
  }

  return tokensStronglyMatch(a.tokens, b.tokens);
}

function findMatchingClusterForAlias(
  alias: RawHardwareCandidate,
  clusters: ReadonlyArray<RawHardwareCandidate[]>
): number {
  if (clusters.length === 0) return -1;

  // 1) Exact trackSettings.deviceId match
  if (alias.trackSettingsDeviceId) {
    const idx = clusters.findIndex((cl) =>
      cl.some((m) => m.deviceId === alias.trackSettingsDeviceId)
    );
    if (idx >= 0) return idx;
  }

  const aliasGroup = candidateEffectiveGroupId(alias);

  // 2) Same profileId (respecting distinct groupIds if both specify different non-empty groupIds)
  if (alias.profileId) {
    const idx = clusters.findIndex((cl) =>
      cl.some((m) => {
        if (m.profileId !== alias.profileId) return false;
        const mGroup = candidateEffectiveGroupId(m);
        if (aliasGroup && mGroup && aliasGroup !== mGroup) return false;
        return !resolvePairTag(alias.rawLabel, m.rawLabel);
      })
    );
    if (idx >= 0) return idx;
  }

  // 3) Same verifiable groupId
  if (aliasGroup) {
    const matchingGroupIndices: number[] = [];
    clusters.forEach((cl, i) => {
      if (cl.some((m) => candidateEffectiveGroupId(m) === aliasGroup && !resolvePairTag(alias.rawLabel, m.rawLabel))) {
        matchingGroupIndices.push(i);
      }
    });
    if (matchingGroupIndices.length === 1) {
      return matchingGroupIndices[0];
    }
    if (matchingGroupIndices.length > 1) {
      const tokenMatchIdx = matchingGroupIndices.find((i) =>
        clusters[i].some((m) => tokensStronglyMatch(alias.tokens, m.tokens))
      );
      return tokenMatchIdx ?? matchingGroupIndices[0];
    }
  }

  // 4) Non-empty stripped label matching tokens/substring without conflicting groupId
  const stripped = stripOsRolePrefix(alias.rawLabel).toLowerCase();
  if (stripped.length > 0) {
    let bestIdx = -1;
    let bestScore = 0;
    clusters.forEach((cl, idx) => {
      for (const m of cl) {
        const mGroup = candidateEffectiveGroupId(m);
        if (aliasGroup && mGroup && aliasGroup !== mGroup) continue;
        if (resolvePairTag(alias.rawLabel, m.rawLabel)) continue;

        const mClean = sanitizeAudioDeviceLabel(m.rawLabel).toLowerCase();
        if (mClean && mClean.includes(stripped)) {
          const sc = 100 + scoreHardwareClusterRepresentative(m);
          if (sc > bestScore) {
            bestScore = sc;
            bestIdx = idx;
          }
          continue;
        }
        if (tokensStronglyMatch(alias.tokens, m.tokens)) {
          const sc = 50 + alias.tokens.length;
          if (sc > bestScore) {
            bestScore = sc;
            bestIdx = idx;
          }
        }
      }
    });
    if (bestIdx >= 0) return bestIdx;
  }

  // 5) Unnamed / generic 'default' alias when an identified AudioBox GO is enumerated
  if (stripped.length === 0) {
    const goIdx = clusters.findIndex((cl) =>
      cl.some((m) => m.profileId === 'presonus-audiobox-go')
    );
    if (goIdx >= 0) return goIdx;
  }

  return -1;
}

export function resolveDeviceInfoFromIdOrAlias(
  devices: readonly AudioInputDeviceInfo[],
  deviceId: string | null | undefined
): AudioInputDeviceInfo | null {
  const target = (deviceId ?? 'default').trim() || 'default';
  const direct = devices.find((d) => d.deviceId === target);
  if (direct) return direct;
  return devices.find((d) => d.aliasedDeviceIds?.includes(target)) ?? null;
}

export function buildCanonicalAudioInputDevices(args: {
  enumeratedAudioDevices: readonly RawEnumeratedAudioDevice[];
  openStreams: ReadonlyMap<string, OpenAudioStreamMetadata>;
  lastKnownChannelCounts: ReadonlyMap<string, number>;
  customInputLabels: CustomInputLabelsMap;
  physicalChannelMappings: PhysicalChannelCalibrationMap;
}): AudioInputDeviceInfo[] {
  const hardwareById = new Map<string, RawHardwareCandidate>();
  const defaultAliasEntries: RawHardwareCandidate[] = [];
  const communicationsAliasEntries: RawHardwareCandidate[] = [];

  for (const d of args.enumeratedAudioDevices) {
    if (!d.deviceId || d.deviceId === 'test-synth') continue;
    const stream = args.openStreams.get(d.deviceId);
    const cand = buildHardwareCandidate(
      d.deviceId,
      d.rawLabel || d.label,
      d.groupId,
      stream,
      args.lastKnownChannelCounts.get(d.deviceId)
    );
    if (isCommunicationsAliasEntry(cand.rawLabel, cand.deviceId)) {
      communicationsAliasEntries.push(cand);
    } else if (d.deviceId === 'default' || isDefaultAliasEntry(cand.rawLabel, cand.deviceId)) {
      defaultAliasEntries.push(cand);
    } else if (!hardwareById.has(d.deviceId)) {
      hardwareById.set(d.deviceId, cand);
    }
  }

  // Preserve open non-default/non-communications hardware streams not currently in enumerated list
  for (const [devId, stream] of args.openStreams.entries()) {
    if (!devId || devId === 'test-synth') continue;
    if (isCommunicationsAliasEntry(stream.trackLabel ?? '', devId)) {
      if (!communicationsAliasEntries.some((c) => c.deviceId === devId)) {
        communicationsAliasEntries.push(
          buildHardwareCandidate(devId, stream.trackLabel ?? '', undefined, stream, stream.channelCount)
        );
      }
      continue;
    }
    if (devId === 'default') {
      if (!defaultAliasEntries.some((c) => c.deviceId === 'default')) {
        defaultAliasEntries.push(
          buildHardwareCandidate('default', stream.trackLabel ?? '', undefined, stream, stream.channelCount)
        );
      }
      continue;
    }
    if (!hardwareById.has(devId)) {
      hardwareById.set(
        devId,
        buildHardwareCandidate(devId, stream.trackLabel ?? '', undefined, stream, stream.channelCount)
      );
    }
  }

  // Cluster non-alias physical hardware endpoints via verifiable metadata only
  const clusters: RawHardwareCandidate[][] = [];
  for (const cand of hardwareById.values()) {
    const existingIdx = clusters.findIndex((cl) =>
      cl.some((member) => areSiblingHardwareEndpointsSamePhysicalInterface(member, cand))
    );
    if (existingIdx >= 0) {
      clusters[existingIdx].push(cand);
    } else {
      clusters.push([cand]);
    }
  }

  const clusterAliases: string[][] = clusters.map((cl) => cl.map((m) => m.deviceId));

  // Attach Communications alias IDs strictly into matched cluster (NEVER emit standalone Communications)
  for (const comm of communicationsAliasEntries) {
    const matchedClusterIdx = findMatchingClusterForAlias(comm, clusters);
    if (matchedClusterIdx >= 0) {
      if (!clusterAliases[matchedClusterIdx].includes(comm.deviceId)) {
        clusterAliases[matchedClusterIdx].push(comm.deviceId);
      }
    }
  }

  // Resolve Default alias entries against physical hardware clusters
  const unmergedDefaultEntries: RawHardwareCandidate[] = [];
  for (const defCand of defaultAliasEntries) {
    const matchedClusterIdx = findMatchingClusterForAlias(defCand, clusters);
    if (matchedClusterIdx >= 0) {
      if (!clusterAliases[matchedClusterIdx].includes(defCand.deviceId)) {
        clusterAliases[matchedClusterIdx].push(defCand.deviceId);
      }
      if (
        defCand.trackSettingsDeviceId &&
        !clusterAliases[matchedClusterIdx].includes(defCand.trackSettingsDeviceId)
      ) {
        clusterAliases[matchedClusterIdx].push(defCand.trackSettingsDeviceId);
      }
    } else {
      unmergedDefaultEntries.push(defCand);
    }
  }

  const resolvedHardwareInfos: Array<{
    info: AudioInputDeviceInfo;
    isUnmergedDefault: boolean;
    hasCustomAny: boolean;
  }> = [];

  const emitCluster = (
    members: readonly RawHardwareCandidate[],
    aliasedIds: readonly string[],
    isUnmergedDefault: boolean
  ) => {
    const sorted = [...members].sort(
      (a, b) => scoreHardwareClusterRepresentative(b) - scoreHardwareClusterRepresentative(a)
    );
    const rep = sorted[0];
    const openMember = sorted.find((m) => args.openStreams.has(m.deviceId));
    const provisional = resolveAudioInputIdentity({
      deviceId: rep.deviceId,
      rawLabel: rep.rawLabel,
      groupId: rep.groupId,
      channelCount: 2,
      customLabelsMap: args.customInputLabels,
    });

    const maxClusterKnownCh = sorted.reduce((acc, m) => {
      const k = args.lastKnownChannelCounts.get(m.deviceId) ?? 0;
      return Math.max(acc, k);
    }, 0);

    const channels =
      openMember !== undefined
        ? args.openStreams.get(openMember.deviceId)!.channelCount
        : maxClusterKnownCh > 0
          ? maxClusterKnownCh
          : provisional.profile?.expectedInputChannels ??
            (isUnmergedDefault ? 2 : 2);

    const effMap = getEffectivePhysicalChannelMap({
      deviceSignature: provisional.deviceSignature,
      profile: provisional.profile,
      configuredMappings: args.physicalChannelMappings,
      channelCount: channels,
    });

    const fallbackLabel =
      rep.deviceId === 'default'
        ? 'Placa predeterminada del sistema'
        : `Interfaz de audio (${rep.deviceId.slice(0, 8)})`;

    const identity = resolveAudioInputIdentity({
      deviceId: rep.deviceId,
      rawLabel: rep.rawLabel,
      groupId: rep.groupId,
      channelCount: channels,
      fallbackLabel,
      customLabelsMap: args.customInputLabels,
      physicalChannelMap: effMap.channelMap,
    });

    const isConnected = members.some((m) => args.openStreams.has(m.deviceId));
    const uniqueAliases = Array.from(new Set(aliasedIds));

    resolvedHardwareInfos.push({
      isUnmergedDefault,
      hasCustomAny: identity.physicalInputs.some((p) => Boolean(p.customLabel)),
      info: {
        deviceId: rep.deviceId,
        label:
          rep.rawLabel.trim().length > 0
            ? identity.sanitizedLabel || fallbackLabel
            : fallbackLabel,
        ...(rep.rawLabel ? { rawLabel: rep.rawLabel } : {}),
        ...(rep.groupId ? { groupId: rep.groupId } : {}),
        channelCount: channels,
        connected: isConnected,
        profileId: identity.profileId,
        profileName: identity.profileName,
        manufacturer: identity.manufacturer,
        model: identity.model,
        confidence: identity.confidence,
        deviceSignature: identity.deviceSignature,
        physicalInputs: identity.physicalInputs,
        physicalChannelMap: effMap.channelMap,
        physicalChannelMappingSource: effMap.source,
        physicalChannelMappingSwapped: effMap.swapped,
        physicalChannelMappingVerified: effMap.verified,
        ...(uniqueAliases.length > 0 ? { aliasedDeviceIds: uniqueAliases } : {}),
      },
    });
  };

  // Emit unmatched distinct 'default' FIRST only if it represents a separate physical device (e.g. Realtek)
  // or if no other physical hardware exists yet
  for (const defCand of unmergedDefaultEntries) {
    if (
      resolvedHardwareInfos.some((r) => r.info.deviceId === defCand.deviceId)
    ) {
      continue;
    }
    emitCluster([defCand], [defCand.deviceId], true);
  }

  for (let i = 0; i < clusters.length; i++) {
    emitCluster(clusters[i], clusterAliases[i], false);
  }

  // If no hardware at all AND no default entry in enumeratedAudioDevices (e.g. fresh headless AudioEngine),
  // expose the clean system default placeholder so the engine snapshot stays well-formed
  if (resolvedHardwareInfos.length === 0) {
    const defStream = args.openStreams.get('default');
    const fallbackCand = buildHardwareCandidate(
      'default',
      defStream?.trackLabel ?? '',
      undefined,
      defStream,
      args.lastKnownChannelCounts.get('default')
    );
    emitCluster([fallbackCand], ['default'], true);
  }

  // Disambiguate label collisions across TWO genuinely distinct physical devices sharing the same model/name
  const nonDefaultItems = resolvedHardwareInfos.filter((r) => !r.isUnmergedDefault);
  const sigCounts = new Map<string, number>();
  for (const item of nonDefaultItems) {
    const key = item.info.deviceSignature || item.info.label;
    sigCounts.set(key, (sigCounts.get(key) ?? 0) + 1);
  }
  const sigSeen = new Map<string, number>();
  for (const item of resolvedHardwareInfos) {
    if (item.isUnmergedDefault) continue;
    const key = item.info.deviceSignature || item.info.label;
    const total = sigCounts.get(key) ?? 1;
    if (total <= 1) continue;
    const unitNum = (sigSeen.get(key) ?? 0) + 1;
    sigSeen.set(key, unitNum);
    item.info.label = `${item.info.label} (#${unitNum})`;
    if (item.info.physicalInputs) {
      item.info.physicalInputs = item.info.physicalInputs.map((desc) => {
        if (desc.customLabel) return desc;
        const idxPrefix = `${desc.inputChannel} `;
        if (desc.label.startsWith(idxPrefix)) {
          const rest = desc.label.slice(idxPrefix.length);
          const dashIdx = rest.indexOf(' - ');
          if (dashIdx > 0) {
            return {
              ...desc,
              label: `${desc.inputChannel} ${rest.slice(0, dashIdx)} (#${unitNum})${rest.slice(dashIdx)}`,
            };
          }
        }
        return {
          ...desc,
          label: `${desc.label} (#${unitNum})`,
        };
      });
    }
  }

  const devices: AudioInputDeviceInfo[] = resolvedHardwareInfos.map((r) => r.info);

  const synthIdentity = resolveAudioInputIdentity({
    deviceId: 'test-synth',
    rawLabel: 'Sinte de prueba interno',
    channelCount: 1,
    isVirtual: true,
  });
  devices.push({
    deviceId: 'test-synth',
    label: 'Sinte de prueba interno',
    channelCount: 1,
    connected: true,
    isVirtual: true,
    profileId: synthIdentity.profileId,
    profileName: synthIdentity.profileName,
    manufacturer: synthIdentity.manufacturer,
    model: synthIdentity.model,
    confidence: synthIdentity.confidence,
    deviceSignature: synthIdentity.deviceSignature,
    physicalInputs: synthIdentity.physicalInputs,
    aliasedDeviceIds: ['test-synth'],
  });

  return devices;
}

export function parseChannelInputSelectorValue(
  rawValue: string
): { deviceId: string; inputChannel: number } | null {
  const trimmed = (rawValue ?? '').trim();
  if (!trimmed || trimmed.startsWith('__missing__::')) return null;
  if (trimmed === 'test-synth') {
    return { deviceId: 'test-synth', inputChannel: 1 };
  }
  const sepIdx = trimmed.lastIndexOf('::');
  if (sepIdx <= 0) {
    return { deviceId: trimmed, inputChannel: 1 };
  }
  const devId = trimmed.slice(0, sepIdx).trim();
  const chNum = Number(trimmed.slice(sepIdx + 2));
  return {
    deviceId: devId || 'default',
    inputChannel:
      Number.isFinite(chNum) && chNum >= 1
        ? Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.round(chNum))
        : 1,
  };
}

export function buildChannelInputSelectorModel(args: {
  audioInputDevices: readonly AudioInputDeviceInfo[];
  audioInputDeviceId: string | null | undefined;
  audioInputChannel: number | null | undefined;
  defaultChannelFallback: number;
  availablePhysicalInputs: number;
  includeTestSynth?: boolean;
}): ChannelInputSelectorModel {
  const includeSynth = args.includeTestSynth !== false;
  const rawDeviceId =
    typeof args.audioInputDeviceId === 'string' && args.audioInputDeviceId.trim().length > 0
      ? args.audioInputDeviceId.trim()
      : 'default';
  const rawInputChannel = Math.max(
    1,
    Math.min(
      MAX_PHYSICAL_AUDIO_CHANNELS,
      Math.floor(args.audioInputChannel ?? args.defaultChannelFallback ?? 1)
    )
  );

  const nonVirtualDevices = args.audioInputDevices.filter((d) => !d.isVirtual);
  const options: ChannelInputSelectorOption[] = [];
  const seenOptionKeys = new Set<string>();

  if (nonVirtualDevices.length > 0) {
    for (const dev of nonVirtualDevices) {
      const chCount = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, dev.channelCount || 2));
      const descs =
        dev.physicalInputs && dev.physicalInputs.length >= chCount
          ? dev.physicalInputs.slice(0, chCount)
          : buildPhysicalInputDescriptors(chCount, false, {
              cleanDeviceName: dev.label,
            });
      for (const desc of descs) {
        const key = `${dev.deviceId}::${desc.inputChannel}`;
        if (seenOptionKeys.has(key)) continue;
        seenOptionKeys.add(key);
        options.push({
          value: key,
          label: desc.label,
          shortLabel: desc.shortLabel,
          deviceId: dev.deviceId,
          inputChannel: desc.inputChannel,
        });
      }
    }
  } else {
    const fallbackCount = Math.max(2, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, args.availablePhysicalInputs || 2));
    const fallbackDescs = buildPhysicalInputDescriptors(fallbackCount, false, {
      cleanDeviceName: 'Placa predeterminada',
      useGenericNumberedNames: true,
    });
    for (const desc of fallbackDescs) {
      const key = `default::${desc.inputChannel}`;
      seenOptionKeys.add(key);
      options.push({
        value: key,
        label: desc.label,
        shortLabel: desc.shortLabel,
        deviceId: 'default',
        inputChannel: desc.inputChannel,
      });
    }
  }

  if (includeSynth) {
    options.push({
      value: 'test-synth::1',
      label: 'Sinte Prueba',
      shortLabel: 'SINTE',
      deviceId: 'test-synth',
      inputChannel: 1,
      isVirtual: true,
    });
  }

  if (rawDeviceId === 'test-synth') {
    const synthDev = args.audioInputDevices.find((d) => d.isVirtual || d.deviceId === 'test-synth') ?? null;
    return {
      options,
      selectedValue: 'test-synth::1',
      configuredDeviceId: rawDeviceId,
      activeDeviceId: 'test-synth',
      activeInputChannel: 1,
      activeDeviceInfo: synthDev,
      activePhysicalDescriptor: synthDev?.physicalInputs?.[0] ?? {
        inputChannel: 1,
        webAudioChannelIndex: 0,
        label: 'Sinte Prueba',
        shortLabel: 'SINTE',
      },
      isVirtual: true,
      isConnected: true,
      isMissingSavedSelection: false,
    };
  }

  let matchedDev =
    nonVirtualDevices.find((d) => d.deviceId === rawDeviceId) ??
    nonVirtualDevices.find((d) => d.aliasedDeviceIds?.includes(rawDeviceId)) ??
    null;

  // If no physical devices were passed at all and configured is 'default', resolve against placeholder default
  if (!matchedDev && nonVirtualDevices.length === 0 && rawDeviceId === 'default') {
    const count = Math.max(2, args.availablePhysicalInputs || 2);
    const resolvedCh = rawInputChannel > count ? ((rawInputChannel - 1) % count) + 1 : rawInputChannel;
    const selectedOpt = options.find((o) => o.deviceId === 'default' && o.inputChannel === resolvedCh) ?? options[0];
    return {
      options,
      selectedValue: selectedOpt?.value ?? `default::${resolvedCh}`,
      configuredDeviceId: rawDeviceId,
      activeDeviceId: 'default',
      activeInputChannel: resolvedCh,
      activeDeviceInfo: null,
      activePhysicalDescriptor: selectedOpt
        ? {
            inputChannel: selectedOpt.inputChannel,
            webAudioChannelIndex: selectedOpt.inputChannel - 1,
            label: selectedOpt.label,
            shortLabel: selectedOpt.shortLabel,
          }
        : null,
      isVirtual: false,
      isConnected: false,
      isMissingSavedSelection: false,
    };
  }

  if (matchedDev) {
    const devChCount = Math.max(1, matchedDev.channelCount || 2);
    const wasImplicitAlias = rawDeviceId !== matchedDev.deviceId;
    let resolvedCh = rawInputChannel;
    if (resolvedCh > devChCount && wasImplicitAlias) {
      resolvedCh = ((resolvedCh - 1) % devChCount) + 1;
    }

    const targetValue = `${matchedDev.deviceId}::${resolvedCh}`;
    const existingOpt = options.find((o) => o.value === targetValue);
    if (!existingOpt) {
      const unavailableLabel = `No disponible: Entrada ${resolvedCh} (${matchedDev.label})`;
      options.unshift({
        value: `__missing__::${matchedDev.deviceId}::${resolvedCh}`,
        label: unavailableLabel,
        shortLabel: `EF ${resolvedCh}`,
        deviceId: matchedDev.deviceId,
        inputChannel: resolvedCh,
        isMissing: true,
      });
      return {
        options,
        selectedValue: `__missing__::${matchedDev.deviceId}::${resolvedCh}`,
        configuredDeviceId: rawDeviceId,
        activeDeviceId: matchedDev.deviceId,
        activeInputChannel: resolvedCh,
        activeDeviceInfo: matchedDev,
        activePhysicalDescriptor: null,
        isVirtual: false,
        isConnected: matchedDev.connected,
        isMissingSavedSelection: true,
      };
    }

    const desc =
      matchedDev.physicalInputs?.find((p) => p.inputChannel === resolvedCh) ?? {
        inputChannel: resolvedCh,
        webAudioChannelIndex: resolvedCh - 1,
        label: existingOpt.label,
        shortLabel: existingOpt.shortLabel,
      };

    return {
      options,
      selectedValue: targetValue,
      configuredDeviceId: rawDeviceId,
      activeDeviceId: matchedDev.deviceId,
      activeInputChannel: resolvedCh,
      activeDeviceInfo: matchedDev,
      activePhysicalDescriptor: desc,
      isVirtual: false,
      isConnected: matchedDev.connected,
      isMissingSavedSelection: false,
    };
  }

  // Explicit saved physical device is disconnected/missing: NEVER substitute 'default' silently
  const missingValue = `__missing__::${rawDeviceId}::${rawInputChannel}`;
  options.unshift({
    value: missingValue,
    label: `No disponible: ${rawDeviceId.slice(0, 14)} · Entrada ${rawInputChannel}`,
    shortLabel: `EF ${rawInputChannel}`,
    deviceId: rawDeviceId,
    inputChannel: rawInputChannel,
    isMissing: true,
  });

  return {
    options,
    selectedValue: missingValue,
    configuredDeviceId: rawDeviceId,
    activeDeviceId: rawDeviceId,
    activeInputChannel: rawInputChannel,
    activeDeviceInfo: null,
    activePhysicalDescriptor: null,
    isVirtual: false,
    isConnected: false,
    isMissingSavedSelection: true,
  };
}
