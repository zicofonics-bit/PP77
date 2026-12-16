import type { MachineId } from './Machine';
import type {
  EqualizerHardwareConfig,
  EqualizerTopology,
  PreampHardwareConfig,
} from './MachineHardwareConfig';
import { defaultMachineRegistry } from './MachineRegistry';

export interface HardwarePreampModuleDescriptor {
  readonly modelId: MachineId;
  readonly shortName: string;
  readonly displayName: string;
  readonly releaseYear: number;
  readonly summary: string;
  readonly config: PreampHardwareConfig;
}

export interface HardwareEqualizerModuleDescriptor {
  readonly modelId: MachineId;
  readonly shortName: string;
  readonly displayName: string;
  readonly releaseYear: number;
  readonly topology: EqualizerTopology;
  readonly summary: string;
  readonly config: EqualizerHardwareConfig;
}

function summarizePreamp(config: PreampHardwareConfig): string {
  const trim = config.trimRangeDb.value;
  const maxV = config.maxInputVolts.value;
  const hasOl = config.hasOverloadLed !== false;
  const ol = config.overloadLedAboveNominalDb.value;
  const topoLabel =
    config.topology === 'discrete-jfet-class-a'
      ? 'Clase A JFET/BJT'
      : config.topology === 'discrete-fet-njm4560'
      ? 'FET + NJM4560D'
      : config.topology === 'fostex-250-mic-line'
      ? 'MIC/LINE 50 kΩ (+12 dBV)'
      : config.topology === 'fostex-x15-mic-line'
      ? 'NJM4559DF + BJT (MIC 50kΩ / LINE 20kΩ)'
      : config.topology === 'yamaha-mm30-mic-line'
      ? 'MM30 MIC/LINE (600 Ω–10 kΩ)'
      : config.topology === 'clarion-5500-low-normal'
      ? 'Clarion FET/OP-AMP (Mic/Line/Hi-Z)'
      : config.topology === 'cutec-mr402-mic-line'
      ? 'MIC −60 dBV / LINE −20 dBV (sin TRIM/OL)'
      : 'Dif. JFET/NJM072D';
  if (config.topology === 'cutec-mr402-mic-line') {
    return 'MIC −60 dBV · LINE −20 dBV · Sin OL LED · Cutec MR402';
  }
  return hasOl
    ? `Trim ${trim} dB · Máx ${maxV} V · OL +${ol} dB · ${topoLabel}`
    : `Trim ${trim} dB · Máx ${maxV} V · Sin OL LED · ${topoLabel}`;
}

function summarizeEqualizer(config: EqualizerHardwareConfig): string {
  if (config.topology === 'none') {
    return 'Sin EQ integrado (NOT_APPLICABLE)';
  }
  if (config.topology === 'two-band-shelving') {
    const lowHz = config.lowShelfCornerHz?.value ?? config.lowMidMinHz.value;
    const highKhz = Math.round((config.highShelfCornerHz?.value ?? config.midHighMaxHz.value) / 1000);
    return `Baxandall acoplado ${lowHz}Hz/${highKhz}kHz ±${config.gainRangeDb.value} dB`;
  }
  if (config.topology === 'two-band-shelf-peak') {
    const lowHz = config.lowShelfCornerHz?.value ?? 300;
    const highKhz = Math.round((config.highPeakCenterHz?.value ?? 4000) / 1000);
    return `Shelf ${lowHz}Hz / Peak ${highKhz}kHz ±${config.gainRangeDb.value} dB`;
  }
  if (config.topology === 'single-band-high-shelf') {
    const highKhz = Math.round((config.highShelfCornerHz?.value ?? 10000) / 1000);
    return `TONE MM30 High-Shelf ${highKhz}kHz ±${config.gainRangeDb.value} dB`;
  }
  if (config.topology === 'two-band-bass-treble') {
    const lowHz = config.lowShelfCornerHz?.value ?? 100;
    const highKhz = Math.round((config.highShelfCornerHz?.value ?? 10000) / 1000);
    if (config.circuitModel === 'fostex-x15') {
      return `X-15 Tone ${lowHz}Hz / ${highKhz}kHz ±${config.gainRangeDb.value} dB`;
    }
    return `Bass/Treble ${lowHz}Hz / ${highKhz}kHz ±${config.gainRangeDb.value} dB`;
  }
  const opLabel = config.circuitModel === 'tascam-246' ? 'NJM4560DX' : 'Puente Wien';
  return `${opLabel} ${config.lowMidMinHz.value}–${config.midHighMaxHz.value / 1000}kHz ±${config.gainRangeDb.value} dB`;
}

/**
 * Lists original Portastudio preamp hardware modules in ascending historical release order.
 * Strictly separate from the Universal Effects Catalog.
 */
export function listPreampHardwareModules(): HardwarePreampModuleDescriptor[] {
  return defaultMachineRegistry.listDspImplemented().map((entry) => {
    const hw = entry.hardwareConfig!;
    return {
      modelId: entry.machineId,
      shortName: hw.identity.shortName,
      displayName: hw.identity.displayName,
      releaseYear: entry.releaseYear,
      summary: summarizePreamp(hw.preamp),
      config: hw.preamp,
    };
  });
}

/**
 * Lists original Portastudio equalizer hardware modules in ascending historical release order.
 * Strictly separate from the Universal Effects Catalog. Excludes machines with topology 'none'.
 */
export function listEqualizerHardwareModules(): HardwareEqualizerModuleDescriptor[] {
  return defaultMachineRegistry
    .listDspImplemented()
    .filter((entry) => entry.hardwareConfig!.equalizer.topology !== 'none')
    .map((entry) => {
      const hw = entry.hardwareConfig!;
      return {
        modelId: entry.machineId,
        shortName: hw.identity.shortName,
        displayName: hw.identity.displayName,
        releaseYear: entry.releaseYear,
        topology: hw.equalizer.topology ?? 'two-band-parametric',
        summary: summarizeEqualizer(hw.equalizer),
        config: hw.equalizer,
      };
    });
}

export function resolvePreampModuleConfig(
  modelId?: MachineId | null,
  fallbackConfig?: PreampHardwareConfig
): { modelId: MachineId; shortName: string; releaseYear: number; config: PreampHardwareConfig } {
  const entry = modelId ? defaultMachineRegistry.getEntry(modelId) : undefined;
  if (entry?.hardwareConfig && entry.implementationStatus === 'full-dsp') {
    return {
      modelId: entry.machineId,
      shortName: entry.hardwareConfig.identity.shortName,
      releaseYear: entry.releaseYear,
      config: entry.hardwareConfig.preamp,
    };
  }
  const fallback = defaultMachineRegistry.resolveHardwareConfig(null);
  return {
    modelId: fallback.resolvedMachineId,
    shortName: fallback.hardwareConfig.identity.shortName,
    releaseYear: fallback.hardwareConfig.identity.releaseYear,
    config: fallbackConfig ?? fallback.hardwareConfig.preamp,
  };
}

export function resolveEqualizerModuleConfig(
  modelId?: MachineId | null,
  fallbackConfig?: EqualizerHardwareConfig
): { modelId: MachineId; shortName: string; releaseYear: number; config: EqualizerHardwareConfig } {
  const entry = modelId ? defaultMachineRegistry.getEntry(modelId) : undefined;
  if (entry?.hardwareConfig && entry.implementationStatus === 'full-dsp') {
    return {
      modelId: entry.machineId,
      shortName: entry.hardwareConfig.identity.shortName,
      releaseYear: entry.releaseYear,
      config: entry.hardwareConfig.equalizer,
    };
  }
  const fallback = defaultMachineRegistry.resolveHardwareConfig(null);
  return {
    modelId: fallback.resolvedMachineId,
    shortName: fallback.hardwareConfig.identity.shortName,
    releaseYear: fallback.hardwareConfig.identity.releaseYear,
    config: fallbackConfig ?? fallback.hardwareConfig.equalizer,
  };
}
