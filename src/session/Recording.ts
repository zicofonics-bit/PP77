export interface RecordingRegion {
  id: string;
  startPosition: number; // physical tape start position in meters
  endPosition: number; // physical tape end position in meters
  audioAssetId: string;
  generation: number;
  sourceMachineId: string;
  tapeProfileId: string;
  recordingLevel: number;
  speed: number; // ips
  dbxEnabled: boolean;
  /** Optional noise reduction encoding mode recorded onto this region (OFF / Dolby B / Dolby C / dbx). */
  nrMode?: 'off' | 'dolby-b' | 'dolby-c' | 'dbx-type-ii';
  eraseState: 'clean' | 'erased' | 'incomplete-erase';
  recordedAtIso: string;
}

/**
 * Applies destructive overwrite semantics (Spec 6.4):
 * Existing recording regions overlapping [startPosition, endPosition] are
 * trimmed or removed permanently—never kept as recoverable hidden layers.
 */
export function applyDestructiveRegionOverwrite(
  existing: RecordingRegion[],
  incoming: RecordingRegion
): { nextRegions: RecordingRegion[]; discardedAssetIds: string[] } {
  const nextRegions: RecordingRegion[] = [];
  const discardedAssetIds: string[] = [];

  for (const region of existing) {
    // Non-overlapping before or after
    if (region.endPosition <= incoming.startPosition || region.startPosition >= incoming.endPosition) {
      nextRegions.push(region);
      continue;
    }

    // Completely covered -> permanently discarded
    if (region.startPosition >= incoming.startPosition && region.endPosition <= incoming.endPosition) {
      discardedAssetIds.push(region.audioAssetId);
      continue;
    }

    // Left surviving fragment
    if (region.startPosition < incoming.startPosition) {
      nextRegions.push({
        ...region,
        endPosition: incoming.startPosition,
      });
    }

    // Right surviving fragment
    if (region.endPosition > incoming.endPosition) {
      nextRegions.push({
        ...region,
        id: region.startPosition < incoming.startPosition ? `${region.id}-tail` : region.id,
        startPosition: incoming.endPosition,
      });
    }
  }

  nextRegions.push(incoming);
  nextRegions.sort((a, b) => a.startPosition - b.startPosition);

  return { nextRegions, discardedAssetIds };
}
