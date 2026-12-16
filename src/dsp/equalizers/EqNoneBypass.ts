import type { ChannelEqualizer, EqExtraBandParams } from './ChannelEqualizer';

/**
 * Bypass estricto de ecualizador (`NOT_APPLICABLE`) para hardware que carece
 * de sección de EQ por canal (por ejemplo, CUTEC MR402 de 1983).
 *
 * No altera ganancia, fase ni respuesta en frecuencia en ninguna circunstancia.
 */
export class EqNoneBypass implements ChannelEqualizer {
  public readonly topology = 'none' as const;

  public update(
    _lowFreqHz: number,
    _lowGainDb: number,
    _highFreqHz: number,
    _highGainDb: number,
    _immediate?: boolean,
    _extraBands?: EqExtraBandParams
  ): void {
    // Sin ecualizador hardware (NOT_APPLICABLE).
  }

  public reset(): void {
    // Sin estado interno.
  }

  public processSample(x: number): number {
    return Number.isFinite(x) ? x : 0;
  }
}
