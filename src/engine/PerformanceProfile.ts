export type PerformanceProfileId = 'low-latency' | 'balanced' | 'high-quality';

export type TapeInterpolationMode = 'linear' | 'cubic' | 'machine-default';

export interface PerformanceProfileSpec {
  readonly id: PerformanceProfileId;
  readonly label: 'LOW LATENCY' | 'BALANCED' | 'HIGH QUALITY';
  readonly shortLabel: string;
  readonly description: string;
  readonly audioContextLatencyHint: AudioContextLatencyCategory;
  readonly fallbackBufferSize: 256 | 1024 | 2048;
  readonly telemetryRateHz: number;
  readonly maxOversamplingFactor: 1 | 2 | 4 | 8 | 16 | 32;
  readonly tapeInterpolationMode: TapeInterpolationMode;
  readonly enableSelectiveVectorization: boolean;
}

export const DEFAULT_PERFORMANCE_PROFILE: PerformanceProfileId = 'balanced';

export const PERFORMANCE_PROFILES: Record<PerformanceProfileId, PerformanceProfileSpec> = {
  'low-latency': {
    id: 'low-latency',
    label: 'LOW LATENCY',
    shortLabel: 'Baja Latencia',
    description:
      'Prioriza respuesta inmediata en monitoreo en vivo: hint interactive, buffer fallback 256, telemetría ágil (45 Hz), oversampling acotado a 2× e interpolación lineal de cinta.',
    audioContextLatencyHint: 'interactive',
    fallbackBufferSize: 256,
    telemetryRateHz: 45,
    maxOversamplingFactor: 2,
    tapeInterpolationMode: 'linear',
    enableSelectiveVectorization: true,
  },
  balanced: {
    id: 'balanced',
    label: 'BALANCED',
    shortLabel: 'Balanceado',
    description:
      'Perfil de estudio predeterminado: hint balanced, buffer fallback 1024, telemetría 30 Hz, oversampling completo hasta 32× e interpolación nativa por máquina.',
    audioContextLatencyHint: 'balanced',
    fallbackBufferSize: 1024,
    telemetryRateHz: 30,
    maxOversamplingFactor: 32,
    tapeInterpolationMode: 'machine-default',
    enableSelectiveVectorization: true,
  },
  'high-quality': {
    id: 'high-quality',
    label: 'HIGH QUALITY',
    shortLabel: 'Alta Calidad',
    description:
      'Máxima fidelidad para mezcla y masterización: hint playback, buffer fallback 2048, telemetría ligera (20 Hz), oversampling completo 32× e interpolación cúbica de cinta 4 puntos.',
    audioContextLatencyHint: 'playback',
    fallbackBufferSize: 2048,
    telemetryRateHz: 20,
    maxOversamplingFactor: 32,
    tapeInterpolationMode: 'cubic',
    enableSelectiveVectorization: true,
  },
};

export const PERFORMANCE_PROFILE_LIST: readonly PerformanceProfileSpec[] = [
  PERFORMANCE_PROFILES['low-latency'],
  PERFORMANCE_PROFILES.balanced,
  PERFORMANCE_PROFILES['high-quality'],
];

export function isPerformanceProfileId(value: unknown): value is PerformanceProfileId {
  return value === 'low-latency' || value === 'balanced' || value === 'high-quality';
}

export function resolvePerformanceProfile(
  profile?: PerformanceProfileId | null
): PerformanceProfileSpec {
  if (profile && isPerformanceProfileId(profile)) {
    return PERFORMANCE_PROFILES[profile];
  }
  return PERFORMANCE_PROFILES[DEFAULT_PERFORMANCE_PROFILE];
}
