import type { PreampTopology } from '../../machines/MachineHardwareConfig';

/**
 * Referencia de escala interna del motor C.A.S.E.:
 * 0 VU nominal (-10 dBV, ~0.316 V RMS) = 0.1 unidades internas (-20 dBFS pico digital interno).
 */
export const NOMINAL_0VU_INTERNAL = 0.1;

/**
 * Contrato común para módulos de preamplificador intercambiables por canal.
 * Cada topología analógica posee su propia implementación física independiente.
 */
export interface ChannelPreamp {
  readonly topology: PreampTopology;
  setTrimDb(trimDb: number, immediate?: boolean): void;
  getTrimDb(): number;
  hasHardwareOverloadLed(): boolean;
  isOverloadLedLit(): boolean;
  reset(): void;
  processSample(inputSample: number, applyTrim?: boolean): number;
}
