import type { PreampHardwareConfig, PreampTopology } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';
import { Preamp144 } from './Preamp144';
import { Preamp244 } from './Preamp244';
import { Preamp246 } from './Preamp246';
import { PreampFostex250 } from './PreampFostex250';
import { PreampFostexX15 } from './PreampFostexX15';
import { PreampYamahaMm30 } from './PreampYamahaMm30';
import { PreampClarion5500 } from './PreampClarion5500';
import { PreampCutecMr402 } from './PreampCutecMr402';

export { NOMINAL_0VU_INTERNAL };
export type { ChannelPreamp };

/**
 * Crea el preamplificador específico según la topología analógica declarada en la configuración.
 */
export function createChannelPreamp(
  sampleRate: number,
  preampConfig: PreampHardwareConfig = TASCAM_244_CONFIG.preamp
): ChannelPreamp {
  if (preampConfig.topology === 'discrete-jfet-class-a') {
    return new Preamp144(sampleRate, preampConfig);
  }
  if (preampConfig.topology === 'discrete-fet-njm4560') {
    return new Preamp246(sampleRate, preampConfig);
  }
  if (preampConfig.topology === 'fostex-250-mic-line') {
    return new PreampFostex250(sampleRate, preampConfig);
  }
  if (preampConfig.topology === 'fostex-x15-mic-line') {
    return new PreampFostexX15(sampleRate, preampConfig);
  }
  if (preampConfig.topology === 'yamaha-mm30-mic-line') {
    return new PreampYamahaMm30(sampleRate, preampConfig);
  }
  if (preampConfig.topology === 'clarion-5500-low-normal') {
    return new PreampClarion5500(sampleRate, preampConfig);
  }
  if (preampConfig.topology === 'cutec-mr402-mic-line') {
    return new PreampCutecMr402(sampleRate, preampConfig);
  }
  return new Preamp244(sampleRate, preampConfig);
}

/**
 * Fachada retrocompatible para llamadas existentes a `new TascamPreamp(sr, cfg)`:
 * delega íntegramente al modelo físico correspondiente (`Preamp144`, `Preamp244` o `Preamp246`)
 * sin compartir una implementación genérica de saturación ni de filtrado.
 */
export class TascamPreamp implements ChannelPreamp {
  public readonly topology: PreampTopology;
  private readonly impl: ChannelPreamp;

  constructor(sampleRate: number, preampConfig: PreampHardwareConfig = TASCAM_244_CONFIG.preamp) {
    this.impl = createChannelPreamp(sampleRate, preampConfig);
    this.topology = this.impl.topology;
  }

  public setTrimDb(trimDb: number, immediate = false): void {
    this.impl.setTrimDb(trimDb, immediate);
  }

  public getTrimDb(): number {
    return this.impl.getTrimDb();
  }

  public hasHardwareOverloadLed(): boolean {
    return this.impl.hasHardwareOverloadLed();
  }

  public isOverloadLedLit(): boolean {
    return this.impl.isOverloadLedLit();
  }

  public reset(): void {
    this.impl.reset();
  }

  public processSample(inputSample: number, applyTrim = true): number {
    return this.impl.processSample(inputSample, applyTrim);
  }
}
