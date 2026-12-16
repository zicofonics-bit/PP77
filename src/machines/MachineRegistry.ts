import { Machine, MachineCapabilityProfile, MachineId, RecordingMode } from './Machine';
import { MachineImplementationStatus, PortastudioHardwareConfig } from './MachineHardwareConfig';
import {
  FOSTEX_250_CAPABILITIES,
  FOSTEX_250_HARDWARE_CONFIG,
  Fostex250Machine,
} from './fostex250/Fostex250Config';
import {
  FOSTEX_X15_CAPABILITIES,
  FOSTEX_X15_HARDWARE_CONFIG,
  FostexX15Machine,
} from './fostexX15/FostexX15Config';
import {
  TASCAM_244_CAPABILITIES,
  TASCAM_244_HARDWARE_CONFIG,
  Tascam244Machine,
} from './tascam244/Tascam244Config';
import {
  TASCAM_246_CAPABILITIES,
  TASCAM_246_HARDWARE_CONFIG,
  Tascam246Machine,
} from './tascam246/Tascam246Config';
import { TEAC_144_HARDWARE_CONFIG } from './teac144/Teac144Config';
import { TEAC_144_CAPABILITIES, Teac144Machine } from './teac144/Teac144Profile';
import {
  YAMAHA_MT44_CAPABILITIES,
  YAMAHA_MT44_HARDWARE_CONFIG,
  YamahaMt44Machine,
} from './yamahaMt44/YamahaMt44HardwareConfig';
import {
  CLARION_5500_CAPABILITIES,
  CLARION_5500_HARDWARE_CONFIG,
  Clarion5500Machine,
} from './clarion5500/Clarion5500HardwareConfig';
import {
  CUTEC_MR402_CAPABILITIES,
  CUTEC_MR402_HARDWARE_CONFIG,
  CutecMr402Machine,
} from './cutecMr402/CutecMr402Config';

export const DEFAULT_MACHINE_ID: MachineId = 'tascam-244';

export interface RegisteredMachineEntry {
  readonly machineId: MachineId;
  readonly displayName: string;
  readonly releaseYear: number;
  readonly implementationStatus: MachineImplementationStatus;
  readonly capabilities: MachineCapabilityProfile;
  readonly hardwareConfig?: PortastudioHardwareConfig;
  readonly createMachine: () => Machine;
}

export interface ResolvedMachineConfigResult {
  readonly requestedMachineId: MachineId | undefined;
  readonly resolvedMachineId: MachineId;
  readonly hardwareConfig: PortastudioHardwareConfig;
  readonly machine: Machine;
  readonly implementationStatus: MachineImplementationStatus;
  readonly usedFallback: boolean;
  readonly reason?: string;
}

class ConfiguredPortastudioMachine implements Machine {
  public readonly capabilities: MachineCapabilityProfile;
  public readonly hardwareConfig: PortastudioHardwareConfig;

  constructor(hardwareConfig: PortastudioHardwareConfig) {
    this.hardwareConfig = hardwareConfig;
    this.capabilities = hardwareConfig.capabilities;
  }

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode] ?? 0;
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}

export class MachineRegistry {
  private readonly entries = new Map<MachineId, RegisteredMachineEntry>();

  constructor() {
    this.registerBuiltinMachines();
  }

  private registerBuiltinMachines(): void {
    this.register({
      machineId: 'tascam-244',
      displayName: TASCAM_244_CAPABILITIES.displayName,
      releaseYear: TASCAM_244_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: TASCAM_244_CAPABILITIES,
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
      createMachine: () => new Tascam244Machine(),
    });

    this.register({
      machineId: 'tascam-246',
      displayName: TASCAM_246_CAPABILITIES.displayName,
      releaseYear: TASCAM_246_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: TASCAM_246_CAPABILITIES,
      hardwareConfig: TASCAM_246_HARDWARE_CONFIG,
      createMachine: () => new Tascam246Machine(),
    });

    this.register({
      machineId: 'teac-144',
      displayName: TEAC_144_CAPABILITIES.displayName,
      releaseYear: TEAC_144_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: TEAC_144_CAPABILITIES,
      hardwareConfig: TEAC_144_HARDWARE_CONFIG,
      createMachine: () => new Teac144Machine(),
    });

    this.register({
      machineId: 'fostex-250',
      displayName: FOSTEX_250_CAPABILITIES.displayName,
      releaseYear: FOSTEX_250_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: FOSTEX_250_CAPABILITIES,
      hardwareConfig: FOSTEX_250_HARDWARE_CONFIG,
      createMachine: () => new Fostex250Machine(),
    });

    this.register({
      machineId: 'fostex-x15',
      displayName: FOSTEX_X15_CAPABILITIES.displayName,
      releaseYear: FOSTEX_X15_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: FOSTEX_X15_CAPABILITIES,
      hardwareConfig: FOSTEX_X15_HARDWARE_CONFIG,
      createMachine: () => new FostexX15Machine(),
    });

    this.register({
      machineId: 'yamaha-mt44',
      displayName: YAMAHA_MT44_CAPABILITIES.displayName,
      releaseYear: YAMAHA_MT44_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: YAMAHA_MT44_CAPABILITIES,
      hardwareConfig: YAMAHA_MT44_HARDWARE_CONFIG,
      createMachine: () => new YamahaMt44Machine(),
    });

    this.register({
      machineId: 'clarion-5500',
      displayName: CLARION_5500_CAPABILITIES.displayName,
      releaseYear: CLARION_5500_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: CLARION_5500_CAPABILITIES,
      hardwareConfig: CLARION_5500_HARDWARE_CONFIG,
      createMachine: () => new Clarion5500Machine(),
    });

    this.register({
      machineId: 'cutec-mr402',
      displayName: CUTEC_MR402_CAPABILITIES.displayName,
      releaseYear: CUTEC_MR402_CAPABILITIES.releaseYear,
      implementationStatus: 'full-dsp',
      capabilities: CUTEC_MR402_CAPABILITIES,
      hardwareConfig: CUTEC_MR402_HARDWARE_CONFIG,
      createMachine: () => new CutecMr402Machine(),
    });
  }

  public register(entry: RegisteredMachineEntry): void {
    this.entries.set(entry.machineId, entry);
  }

  public registerHardwareConfig(hardwareConfig: PortastudioHardwareConfig): void {
    this.register({
      machineId: hardwareConfig.identity.machineId,
      displayName: hardwareConfig.identity.displayName,
      releaseYear: hardwareConfig.identity.releaseYear,
      implementationStatus: hardwareConfig.identity.implementationStatus,
      capabilities: hardwareConfig.capabilities,
      hardwareConfig,
      createMachine: () => new ConfiguredPortastudioMachine(hardwareConfig),
    });
  }

  public unregister(machineId: MachineId): boolean {
    if (
      machineId === DEFAULT_MACHINE_ID ||
      machineId === 'tascam-246' ||
      machineId === 'teac-144' ||
      machineId === 'fostex-250' ||
      machineId === 'fostex-x15' ||
      machineId === 'yamaha-mt44' ||
      machineId === 'clarion-5500' ||
      machineId === 'cutec-mr402'
    ) {
      return false;
    }
    return this.entries.delete(machineId);
  }

  public getEntry(machineId?: MachineId | null): RegisteredMachineEntry | undefined {
    if (!machineId) return this.entries.get(DEFAULT_MACHINE_ID);
    return this.entries.get(machineId);
  }

  public listAll(): RegisteredMachineEntry[] {
    return Array.from(this.entries.values()).sort(
      (a, b) => a.releaseYear - b.releaseYear || a.displayName.localeCompare(b.displayName)
    );
  }

  public listDspImplemented(): RegisteredMachineEntry[] {
    return this.listAll().filter(
      (e) => e.implementationStatus === 'full-dsp' && e.hardwareConfig !== undefined
    );
  }

  public isDspImplemented(machineId?: MachineId | null): boolean {
    if (!machineId) return true;
    const entry = this.entries.get(machineId);
    return Boolean(entry && entry.implementationStatus === 'full-dsp' && entry.hardwareConfig);
  }

  public resolveMachineId(machineId?: MachineId | null): MachineId {
    if (!machineId || typeof machineId !== 'string' || machineId.trim().length === 0) {
      return DEFAULT_MACHINE_ID;
    }
    const entry = this.entries.get(machineId);
    if (!entry) return DEFAULT_MACHINE_ID;
    return entry.machineId;
  }

  public resolveHardwareConfig(machineId?: MachineId | null): ResolvedMachineConfigResult {
    const requested =
      typeof machineId === 'string' && machineId.trim().length > 0 ? machineId.trim() : undefined;
    const defaultEntry = this.entries.get(DEFAULT_MACHINE_ID)!;

    if (!requested) {
      return {
        requestedMachineId: undefined,
        resolvedMachineId: DEFAULT_MACHINE_ID,
        hardwareConfig: defaultEntry.hardwareConfig!,
        machine: defaultEntry.createMachine(),
        implementationStatus: defaultEntry.implementationStatus,
        usedFallback: false,
      };
    }

    const entry = this.entries.get(requested);
    if (!entry) {
      return {
        requestedMachineId: requested,
        resolvedMachineId: DEFAULT_MACHINE_ID,
        hardwareConfig: defaultEntry.hardwareConfig!,
        machine: defaultEntry.createMachine(),
        implementationStatus: defaultEntry.implementationStatus,
        usedFallback: true,
        reason: `Modelo "${requested}" no registrado; se resuelve usando ${DEFAULT_MACHINE_ID}.`,
      };
    }

    if (entry.implementationStatus !== 'full-dsp' || !entry.hardwareConfig) {
      return {
        requestedMachineId: requested,
        resolvedMachineId: DEFAULT_MACHINE_ID,
        hardwareConfig: defaultEntry.hardwareConfig!,
        machine: defaultEntry.createMachine(),
        implementationStatus: entry.implementationStatus,
        usedFallback: true,
        reason: `El modelo "${entry.displayName}" solo dispone de perfil de capacidades en esta etapa; el motor de audio se resuelve sobre ${DEFAULT_MACHINE_ID}.`,
      };
    }

    return {
      requestedMachineId: requested,
      resolvedMachineId: entry.machineId,
      hardwareConfig: entry.hardwareConfig,
      machine: entry.createMachine(),
      implementationStatus: entry.implementationStatus,
      usedFallback: false,
    };
  }
}

export const defaultMachineRegistry = new MachineRegistry();

export function registerMachineHardwareConfig(hardwareConfig: PortastudioHardwareConfig): void {
  defaultMachineRegistry.registerHardwareConfig(hardwareConfig);
}

export function unregisterMachine(machineId: MachineId): boolean {
  return defaultMachineRegistry.unregister(machineId);
}

export function resolveMachineHardwareConfig(
  machineId?: MachineId | null
): ResolvedMachineConfigResult {
  return defaultMachineRegistry.resolveHardwareConfig(machineId);
}

export function resolveMachineCapabilities(machineId?: MachineId | null): MachineCapabilityProfile {
  const entry = defaultMachineRegistry.getEntry(machineId);
  return entry?.capabilities ?? TASCAM_244_CAPABILITIES;
}

export function listRegisteredMachines(): RegisteredMachineEntry[] {
  return defaultMachineRegistry.listAll();
}

export function isMachineDspImplemented(machineId?: MachineId | null): boolean {
  return defaultMachineRegistry.isDspImplemented(machineId);
}

const KNOWN_MENU_LABELS: Record<string, string> = {
  'teac-144': 'CATE 144 (1979)',
  'fostex-250': 'FOXTEC 250 (1981)',
  'tascam-244': 'CATSAM 244 (1982)',
  'clarion-5500': 'CLARION XD/XA-5500 (1983)',
  'cutec-mr402': 'CUTEC MR402 (1983)',
  'fostex-x15': 'Fostex X-15 (1983)',
  'yamaha-mt44': 'MAHAYA MT44 (1983)',
  'tascam-246': 'CATSAM 246 (1985)',
};

/**
 * Formats a registered machine entry for chronological selection menus.
 * New models registered in the future automatically inherit year-sorted labeling.
 */
export function formatChronologicalMachineMenuLabel(entry: RegisteredMachineEntry): string {
  const known = KNOWN_MENU_LABELS[entry.machineId];
  if (known) return known;

  const shortName = entry.hardwareConfig?.identity.shortName?.trim();
  const rawDisplay = entry.displayName
    .replace(/\s*\(\d{4}\)\s*$/, '')
    .replace(/\s+Portastudio$/i, '')
    .trim();

  return `${shortName || rawDisplay || entry.machineId} (${entry.releaseYear})`;
}
