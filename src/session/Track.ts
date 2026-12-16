import { RecordingRegion } from './Recording';

export interface DBXChannelState {
  encoderActive: boolean;
  decoderActive: boolean;
  rmsEnvelope: number;
}

export interface TrackCalibration {
  recordSensitivityTrimDb: number;
  playbackGainTrimDb: number;
}

export interface TrackState {
  id: number; // 1..N (4 on Portastudio compact cassettes, 12 on Akai MG1212 MK20)
  recordings: RecordingRegion[];
  dbx: DBXChannelState;
  calibration: TrackCalibration;
  playbackEnabled: boolean;
}

export function createInitialTrackStates(trackCount = 4): TrackState[] {
  const safeCount = Math.max(1, Math.min(16, Math.floor(trackCount || 4)));
  const makeTrack = (id: number): TrackState => ({
    id,
    recordings: [],
    dbx: {
      encoderActive: true,
      decoderActive: true,
      rmsEnvelope: 0,
    },
    calibration: {
      recordSensitivityTrimDb: 0,
      playbackGainTrimDb: 0,
    },
    playbackEnabled: true,
  });

  const tracks: TrackState[] = [];
  for (let i = 1; i <= safeCount; i++) {
    tracks.push(makeTrack(i));
  }
  return tracks;
}
