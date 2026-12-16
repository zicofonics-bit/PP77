import { CassetteFormatId } from '../cassette/CassetteFormat';

export interface ExternalStereoSupport {
  id: string;
  title: string;
  format: CassetteFormatId | 'external-stereo-wav';
  deviceUsed: string;
  sourceMachineId: string;
  sourceCassetteId: string;
  sampleRate: number;
  durationSeconds: number;
  createdAtIso: string;
  leftChannel: Float32Array;
  rightChannel: Float32Array;
}

export type StereoTrackPair = '1-2' | '3-4';

export function createExternalStereoSupport(params: {
  id: string;
  title: string;
  deviceUsed: string;
  sourceMachineId: string;
  sourceCassetteId: string;
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
}): ExternalStereoSupport {
  return {
    id: params.id,
    title: params.title,
    format: 'conventional-stereo-cassette',
    deviceUsed: params.deviceUsed,
    sourceMachineId: params.sourceMachineId,
    sourceCassetteId: params.sourceCassetteId,
    sampleRate: params.sampleRate,
    durationSeconds: params.left.length / params.sampleRate,
    createdAtIso: new Date().toISOString(),
    leftChannel: new Float32Array(params.left),
    rightChannel: new Float32Array(params.right),
  };
}

export function getTargetTrackIndicesForStereoPair(pair: StereoTrackPair): [0 | 2, 1 | 3] {
  return pair === '1-2' ? [0, 1] : [2, 3];
}
