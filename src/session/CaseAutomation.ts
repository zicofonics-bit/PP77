import { getProcessorDescriptor } from '../dsp/effects/UniversalProcessorCatalog';
import {
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../machines/HardwareModuleCatalog';
import type { MachineId } from '../machines/Machine';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import type { Clarion5500SystemSessionExtension } from '../machines/clarion5500/Clarion5500Types';
import type { Mm30SessionState } from '../machines/yamahaMt44/Mm30MixerUnit';
import type { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import type { Tascam244Session } from './Session';

export type AutomationMode = 'off' | 'read' | 'write' | 'touch' | 'latch';

export type LegacyChannelAutomationParam =
  | 'fader'
  | 'pan'
  | 'mute'
  | 'auxGain'
  | 'aux2Gain'
  | 'eqLowMidGainDb'
  | 'eqMidHighGainDb'
  | 'eqHighGainDb';

export type ExtendedChannelAutomationParam =
  | 'solo'
  | 'trimDb'
  | 'lineBGain'
  | 'auxPan'
  | 'auxMode'
  | 'aux2Pan'
  | 'aux2Mode'
  | 'eqLowMidFreqHz'
  | 'eqMidHighFreqHz'
  | 'eqHighFreqHz'
  | 'tapeCueGain'
  | 'tapeCuePan'
  | 'monmixLevel'
  | 'monitorLevel'
  | 'busAssignGroup'
  | 'busLAssign'
  | 'busRAssign'
  | 'pgmAssign0'
  | 'pgmAssign1'
  | 'pgmAssign2'
  | 'pgmAssign3'
  | 'xaEffectAssign'
  | 'fxSendA'
  | 'fxSendB';

export type ChannelAutomationParam =
  | LegacyChannelAutomationParam
  | ExtendedChannelAutomationParam;

export type MasterAutomationTargetKey =
  | 'master:fader'
  | 'master:auxIn1Level'
  | 'master:auxIn2Level'
  | 'master:mm30AuxInLevel'
  | 'master:graphicEqEnabled'
  | `master:graphicEqBand:${number}`
  | 'master:echoEnabled'
  | 'master:echoMode'
  | 'master:echoTime'
  | 'master:echoDelayMs'
  | 'master:echoRepeat'
  | 'master:echoLevel'
  | 'master:phonesLevel'
  | 'master:insertChainBypass'
  | `master:fxBusBypass:${string}`;

export type AutomationTargetKey =
  | `ch:${number}:${ChannelAutomationParam}`
  | `monmix:${number}:${'gain' | 'pan'}`
  | 'auxReturn:gain'
  | `return:${string}:${'volume' | 'pan' | 'mute' | 'solo' | 'chainBypassed'}`
  | `bus:${string}:${'gain' | 'pan' | 'muted' | 'chainBypassed'}`
  | `fx:${string}:${string}`
  | MasterAutomationTargetKey;

export type AutomationInterpolationKind = 'linear' | 'logarithmic' | 'step';

export interface AutomationPoint {
  readonly id: string;
  readonly positionMeters: number;
  readonly value: number;
}

export interface AutomationLane {
  readonly id: string;
  readonly target: AutomationTargetKey;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  readonly unit: string;
  readonly stepCurve?: boolean;
  readonly interpolation?: AutomationInterpolationKind;
  readonly bypassed?: boolean;
  readonly mode?: 'inherit' | AutomationMode;
  readonly points: readonly AutomationPoint[];
}

export interface AutomationChannelConfig {
  readonly enabled: boolean;
  readonly mode: 'inherit' | AutomationMode;
}

export interface AutomationTouchGlide {
  readonly startMeters: number;
  readonly endMeters: number;
  readonly fromValue: number;
}

export interface CaseAutomationState {
  readonly version: 1;
  readonly enabled: boolean;
  readonly globalMode: AutomationMode;
  /** Tiempo de retorno progresivo en modo TOUCH al soltar el control (en segundos). */
  readonly touchReturnSeconds?: number;
  /** Configuración por canal: habilitación y modo individual de automatización. */
  readonly channelConfigs?: Readonly<Record<string, AutomationChannelConfig>>;
  /** Tracks currently held/touched parameters so 'touch' mode suspends overwrite suppression safely. */
  readonly touchedTargets?: Readonly<Record<string, boolean>>;
  /** Tracks latched parameters currently holding a manual value so mid-pass curve reads do not overwrite them. */
  readonly latchedTargets?: Readonly<Record<string, boolean>>;
  /** Transiciones de retorno gradual pendientes tras soltar un control en modo TOUCH. */
  readonly touchReleaseGlides?: Readonly<Record<string, AutomationTouchGlide>>;
  readonly lanes: readonly AutomationLane[];
}

export interface AutomationSegmentClipboard {
  readonly sourceTarget: AutomationTargetKey;
  readonly startMeters: number;
  readonly endMeters: number;
  readonly durationMeters: number;
  readonly points: ReadonlyArray<{ readonly offsetMeters: number; readonly value: number }>;
}

export interface AutomationTargetMeta {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  readonly unit: string;
  readonly stepCurve?: boolean;
  readonly interpolation?: AutomationInterpolationKind;
  readonly valueLabels?: readonly string[];
  readonly group?: 'channel' | 'monmix' | 'return' | 'master' | 'fx';
  readonly groupLabel?: string;
}

export interface ListedAutomationTarget {
  readonly target: AutomationTargetKey;
  readonly meta: AutomationTargetMeta;
}

export interface AutomationHardwareContext {
  readonly routingConfig?: UniversalRoutingGraphConfig | null;
  readonly hardwareConfig?: PortastudioHardwareConfig | null;
  readonly session?: Tascam244Session | null;
  readonly channelEqModelId?: MachineId | null;
  readonly channelPreampModelId?: MachineId | null;
}

function resolveChannelModuleIdsForTarget(
  target: AutomationTargetKey,
  ctx?: AutomationHardwareContext
): { eqModelId?: MachineId | null; preModelId?: MachineId | null } {
  const fallbackMachine = ctx?.hardwareConfig?.identity.machineId;
  const chNum = parseChannelNumberFromTarget(target);
  const ch =
    chNum !== null && ctx?.session?.mixer?.channels
      ? ctx.session.mixer.channels[chNum - 1]
      : undefined;
  return {
    eqModelId: ctx?.channelEqModelId ?? ch?.eqModelId ?? fallbackMachine,
    preModelId: ctx?.channelPreampModelId ?? ch?.preampModelId ?? fallbackMachine,
  };
}

export function resolveAutomationInterpolation(meta: {
  unit?: string;
  min: number;
  max: number;
  stepCurve?: boolean;
  interpolation?: AutomationInterpolationKind;
}): AutomationInterpolationKind {
  if (meta.stepCurve || meta.interpolation === 'step') {
    return 'step';
  }
  if (meta.interpolation === 'logarithmic') {
    return meta.min > 0 && meta.max > meta.min ? 'logarithmic' : 'linear';
  }
  if (meta.interpolation === 'linear') {
    return 'linear';
  }
  if (
    (meta.unit === 'Hz' || (meta.unit === 'ms' && meta.min > 0 && meta.max / meta.min >= 4)) &&
    meta.min > 0 &&
    meta.max > meta.min
  ) {
    return 'logarithmic';
  }
  return 'linear';
}

export function interpolateAutomationValue(
  a: number,
  b: number,
  t: number,
  kind: AutomationInterpolationKind
): number {
  if (kind === 'step') return a;
  if (kind === 'logarithmic' && a > 0 && b > 0) {
    return a * Math.pow(b / a, t);
  }
  return a + (b - a) * t;
}

const CHANNEL_PARAM_META: Readonly<
  Record<
    ChannelAutomationParam,
    {
      label: string;
      min: number;
      max: number;
      defaultValue: number;
      unit: string;
      stepCurve?: boolean;
      interpolation?: AutomationInterpolationKind;
      valueLabels?: readonly string[];
    }
  >
> = {
  fader: { label: 'Fader', min: 0, max: 1, defaultValue: 0, unit: '' },
  pan: { label: 'Pan', min: -1, max: 1, defaultValue: 0, unit: '' },
  mute: { label: 'Mute', min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true },
  solo: { label: 'Solo', min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true },
  trimDb: { label: 'Preamp Trim', min: 0, max: 50, defaultValue: 0, unit: 'dB' },
  lineBGain: { label: 'Line B', min: 0, max: 1, defaultValue: 0, unit: '' },
  auxGain: { label: 'AUX 1', min: 0, max: 1, defaultValue: 0, unit: '' },
  auxPan: { label: 'AUX 1 Pan', min: -1, max: 1, defaultValue: 0, unit: '' },
  auxMode: {
    label: 'AUX 1 Pre/Post',
    min: 0,
    max: 2,
    defaultValue: 0,
    unit: '',
    stepCurve: true,
    valueLabels: ['OFF', 'PRE', 'POST'],
  },
  aux2Gain: { label: 'AUX 2', min: 0, max: 1, defaultValue: 0, unit: '' },
  aux2Pan: { label: 'AUX 2 Pan', min: -1, max: 1, defaultValue: 0, unit: '' },
  aux2Mode: {
    label: 'AUX 2 Pre/Post',
    min: 0,
    max: 2,
    defaultValue: 0,
    unit: '',
    stepCurve: true,
    valueLabels: ['OFF', 'PRE', 'POST'],
  },
  eqLowMidGainDb: { label: 'EQ Low', min: -15, max: 15, defaultValue: 0, unit: 'dB' },
  eqLowMidFreqHz: {
    label: 'EQ Low Freq',
    min: 40,
    max: 1500,
    defaultValue: 250,
    unit: 'Hz',
    interpolation: 'logarithmic',
  },
  eqMidHighGainDb: { label: 'EQ High', min: -15, max: 15, defaultValue: 0, unit: 'dB' },
  eqMidHighFreqHz: {
    label: 'EQ High Freq',
    min: 1000,
    max: 10000,
    defaultValue: 3000,
    unit: 'Hz',
    interpolation: 'logarithmic',
  },
  eqHighGainDb: { label: 'EQ Air', min: -15, max: 15, defaultValue: 0, unit: 'dB' },
  eqHighFreqHz: {
    label: 'EQ Air Freq',
    min: 2500,
    max: 16000,
    defaultValue: 8000,
    unit: 'Hz',
    interpolation: 'logarithmic',
  },
  tapeCueGain: { label: 'Tape Cue', min: 0, max: 1, defaultValue: 0, unit: '' },
  tapeCuePan: { label: 'Tape Cue Pan', min: -1, max: 1, defaultValue: 0, unit: '' },
  monmixLevel: { label: 'MONMIX', min: 0, max: 1, defaultValue: 0, unit: '' },
  monitorLevel: { label: 'Monitor', min: 0, max: 1, defaultValue: 0, unit: '' },
  busAssignGroup: {
    label: 'Bus 1-2 / 3-4',
    min: 0,
    max: 2,
    defaultValue: 0,
    unit: '',
    stepCurve: true,
    valueLabels: ['OFF', '1-2', '3-4'],
  },
  busLAssign: {
    label: 'Bus L Assign',
    min: 0,
    max: 2,
    defaultValue: 0,
    unit: '',
    stepCurve: true,
    valueLabels: ['OFF', 'P1', 'P3'],
  },
  busRAssign: {
    label: 'Bus R Assign',
    min: 0,
    max: 2,
    defaultValue: 0,
    unit: '',
    stepCurve: true,
    valueLabels: ['OFF', 'P2', 'P4'],
  },
  pgmAssign0: { label: 'PGM Pista 1', min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true },
  pgmAssign1: { label: 'PGM Pista 2', min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true },
  pgmAssign2: { label: 'PGM Pista 3', min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true },
  pgmAssign3: { label: 'PGM Pista 4', min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true },
  xaEffectAssign: { label: 'Effect Assign', min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true },
  fxSendA: { label: 'Envío FX A', min: 0, max: 1.5, defaultValue: 0, unit: '' },
  fxSendB: { label: 'Envío FX B', min: 0, max: 1.5, defaultValue: 0, unit: '' },
};

export const AUTOMATION_SLOT_MAX_CHANNELS = 12;
export const AUTOMATION_PARAMS_PER_CHANNEL = 8;
export const AUTOMATION_SLOT_MASTER_FADER =
  AUTOMATION_SLOT_MAX_CHANNELS * AUTOMATION_PARAMS_PER_CHANNEL; // 96
export const AUTOMATION_SLOT_AUX_RETURN = AUTOMATION_SLOT_MASTER_FADER + 1; // 97
export const AUTOMATION_TOTAL_SLOTS = AUTOMATION_SLOT_AUX_RETURN + 1; // 98

const PARAM_OFFSET_MAP: Readonly<Partial<Record<ChannelAutomationParam, number>>> = {
  fader: 0,
  pan: 1,
  mute: 2,
  auxGain: 3,
  aux2Gain: 4,
  eqLowMidGainDb: 5,
  eqMidHighGainDb: 6,
  eqHighGainDb: 7,
};

export const DEFAULT_TOUCH_RETURN_SECONDS = 0.25;

// Zero-allocation dynamic evaluator enums
export const DYN_KIND_CH_EXT = 1;
export const DYN_KIND_MONMIX = 2;
export const DYN_KIND_RETURN = 3;
export const DYN_KIND_MASTER_EXT = 4;
export const DYN_KIND_BUS_STATE = 5;
export const DYN_KIND_FX_SLOT_BYPASS = 6;
export const DYN_KIND_FX_SLOT_PARAM = 7;

export const CH_EXT_PARAM_MAP: Readonly<Record<ExtendedChannelAutomationParam, number>> = {
  solo: 1,
  trimDb: 2,
  lineBGain: 3,
  auxPan: 4,
  auxMode: 5,
  aux2Pan: 6,
  aux2Mode: 7,
  eqLowMidFreqHz: 8,
  eqMidHighFreqHz: 9,
  eqHighFreqHz: 10,
  tapeCueGain: 11,
  tapeCuePan: 12,
  monmixLevel: 13,
  monitorLevel: 14,
  busAssignGroup: 15,
  busLAssign: 16,
  busRAssign: 17,
  pgmAssign0: 18,
  pgmAssign1: 19,
  pgmAssign2: 20,
  pgmAssign3: 21,
  xaEffectAssign: 22,
  fxSendA: 23,
  fxSendB: 24,
};

export const MASTER_EXT_AUX_IN_1 = 1;
export const MASTER_EXT_AUX_IN_2 = 2;
export const MASTER_EXT_MM30_AUX_IN = 3;
export const MASTER_EXT_GRAPHIC_EQ_ENABLED = 4;
export const MASTER_EXT_GRAPHIC_EQ_BAND = 5;
export const MASTER_EXT_ECHO_ENABLED = 6;
export const MASTER_EXT_ECHO_MODE = 7;
export const MASTER_EXT_ECHO_TIME = 8;
export const MASTER_EXT_ECHO_DELAY_MS = 9;
export const MASTER_EXT_ECHO_REPEAT = 10;
export const MASTER_EXT_ECHO_LEVEL = 11;
export const MASTER_EXT_PHONES_LEVEL = 12;
export const MASTER_EXT_INSERT_CHAIN_BYPASS = 13;
export const MASTER_EXT_FX_BUS_BYPASS = 14;

export const RETURN_PARAM_VOLUME = 0;
export const RETURN_PARAM_PAN = 1;
export const RETURN_PARAM_MUTE = 2;
export const RETURN_PARAM_SOLO = 3;
export const RETURN_PARAM_CHAIN_BYPASSED = 4;

export const BUS_PARAM_GAIN = 0;
export const BUS_PARAM_PAN = 1;
export const BUS_PARAM_MUTED = 2;
export const BUS_PARAM_CHAIN_BYPASSED = 3;

const MM30_GRAPHIC_EQ_LABELS = ['60 Hz', '150 Hz', '400 Hz', '1 kHz', '2.4 kHz', '6 kHz', '15 kHz'];
const CLARION_GRAPHIC_EQ_LABELS = ['63 Hz', '160 Hz', '400 Hz', '1 kHz', '2.5 kHz', '6.3 kHz', '16 kHz'];

export function createDefaultAutomationState(): CaseAutomationState {
  return {
    version: 1,
    enabled: false,
    globalMode: 'read',
    touchReturnSeconds: DEFAULT_TOUCH_RETURN_SECONDS,
    channelConfigs: {},
    touchedTargets: {},
    latchedTargets: {},
    touchReleaseGlides: {},
    lanes: [],
  };
}

export function getAutomationSlotIndex(target: AutomationTargetKey): number {
  if (target === 'master:fader') return AUTOMATION_SLOT_MASTER_FADER;
  if (target === 'auxReturn:gain') return AUTOMATION_SLOT_AUX_RETURN;
  if (target.startsWith('ch:')) {
    const parts = target.split(':');
    if (parts.length === 3) {
      const chOneBased = Number(parts[1]);
      const param = parts[2] as ChannelAutomationParam;
      const offset = PARAM_OFFSET_MAP[param];
      if (
        Number.isInteger(chOneBased) &&
        chOneBased >= 1 &&
        chOneBased <= AUTOMATION_SLOT_MAX_CHANNELS &&
        offset !== undefined
      ) {
        return (chOneBased - 1) * AUTOMATION_PARAMS_PER_CHANNEL + offset;
      }
    }
  }
  return -1;
}

export function isValidAutomationTargetKey(target: string): target is AutomationTargetKey {
  if (!target || typeof target !== 'string') return false;
  if (getAutomationSlotIndex(target as AutomationTargetKey) >= 0) return true;
  if (target.startsWith('ch:')) {
    const parts = target.split(':');
    if (parts.length !== 3) return false;
    const ch = Number(parts[1]);
    return (
      Number.isInteger(ch) &&
      ch >= 1 &&
      ch <= AUTOMATION_SLOT_MAX_CHANNELS &&
      parts[2] in CHANNEL_PARAM_META
    );
  }
  if (target.startsWith('monmix:')) {
    const parts = target.split(':');
    if (parts.length !== 3) return false;
    const tr = Number(parts[1]);
    return Number.isInteger(tr) && tr >= 1 && tr <= 4 && (parts[2] === 'gain' || parts[2] === 'pan');
  }
  if (target.startsWith('return:')) {
    const parts = target.split(':');
    return (
      parts.length === 3 &&
      parts[1].length > 0 &&
      (parts[2] === 'volume' ||
        parts[2] === 'pan' ||
        parts[2] === 'mute' ||
        parts[2] === 'solo' ||
        parts[2] === 'chainBypassed')
    );
  }
  if (target.startsWith('bus:')) {
    const parts = target.split(':');
    return (
      parts.length === 3 &&
      parts[1].length > 0 &&
      (parts[2] === 'gain' ||
        parts[2] === 'pan' ||
        parts[2] === 'muted' ||
        parts[2] === 'chainBypassed')
    );
  }
  if (target.startsWith('fx:')) {
    const first = target.indexOf(':');
    const second = target.indexOf(':', first + 1);
    return second > first + 1 && target.length > second + 1;
  }
  if (target.startsWith('master:')) {
    if (
      target === 'master:fader' ||
      target === 'master:auxIn1Level' ||
      target === 'master:auxIn2Level' ||
      target === 'master:mm30AuxInLevel' ||
      target === 'master:graphicEqEnabled' ||
      target === 'master:echoEnabled' ||
      target === 'master:echoMode' ||
      target === 'master:echoTime' ||
      target === 'master:echoDelayMs' ||
      target === 'master:echoRepeat' ||
      target === 'master:echoLevel' ||
      target === 'master:phonesLevel' ||
      target === 'master:insertChainBypass'
    ) {
      return true;
    }
    if (target.startsWith('master:graphicEqBand:')) {
      const b = Number(target.slice('master:graphicEqBand:'.length));
      return Number.isInteger(b) && b >= 0 && b <= 6;
    }
    if (target.startsWith('master:fxBusBypass:')) {
      return target.length > 'master:fxBusBypass:'.length;
    }
  }
  return false;
}

export function makeChannelAutomationTarget(
  channelNumberOneBased: number,
  param: ChannelAutomationParam
): AutomationTargetKey {
  return `ch:${Math.max(1, Math.min(AUTOMATION_SLOT_MAX_CHANNELS, Math.round(channelNumberOneBased)))}:${param}`;
}

export function parseChannelNumberFromTarget(target: string): number | null {
  if (!target.startsWith('ch:')) return null;
  const parts = target.split(':');
  if (parts.length < 3) return null;
  const n = Number(parts[1]);
  return Number.isInteger(n) && n >= 1 && n <= AUTOMATION_SLOT_MAX_CHANNELS ? n : null;
}

export function describeAutomationTarget(
  target: AutomationTargetKey,
  routingConfig?: UniversalRoutingGraphConfig | null,
  hardwareConfig?: PortastudioHardwareConfig | null,
  channelEqModelId?: MachineId | null,
  channelPreampModelId?: MachineId | null
): AutomationTargetMeta {
  const machineId = hardwareConfig?.identity.machineId;

  if (target === 'master:fader') {
    return {
      label:
        machineId === 'clarion-5500'
          ? 'XA-5500 Master Level'
          : machineId === 'yamaha-mt44'
          ? 'MM30 Master Fader'
          : machineId === 'cutec-mr402'
          ? 'Master · MIXDOWN OUT'
          : 'Master Fader',
      min: 0,
      max: 1,
      defaultValue: machineId === 'cutec-mr402' ? 0.75 : 0.7,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:auxIn1Level') {
    return {
      label: 'Master · AUX IN 1 Level',
      min: 0,
      max: 1,
      defaultValue: 1,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:auxIn2Level') {
    return {
      label: 'Master · AUX IN 2 Level',
      min: 0,
      max: 1,
      defaultValue: 1,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:mm30AuxInLevel') {
    return {
      label: 'MM30 · AUX IN Level',
      min: 0,
      max: 1,
      defaultValue: 0.7,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:graphicEqEnabled') {
    return {
      label:
        machineId === 'clarion-5500'
          ? 'XA-5500 · Graphic EQ ON/OFF'
          : machineId === 'yamaha-mt44'
          ? 'MM30 · Graphic EQ ON/OFF'
          : 'Master · Graphic EQ ON/OFF',
      min: 0,
      max: 1,
      defaultValue: 1,
      unit: '',
      stepCurve: true,
      valueLabels: ['OFF', 'ON'],
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target.startsWith('master:graphicEqBand:')) {
    const bandIdx = Math.max(0, Math.min(6, Number(target.slice('master:graphicEqBand:'.length)) || 0));
    const bandLabel =
      machineId === 'clarion-5500'
        ? CLARION_GRAPHIC_EQ_LABELS[bandIdx]
        : MM30_GRAPHIC_EQ_LABELS[bandIdx];
    const prefix =
      machineId === 'clarion-5500'
        ? 'XA-5500 · GEQ'
        : machineId === 'yamaha-mt44'
        ? 'MM30 · GEQ'
        : 'Master · GEQ';
    const geqRange = machineId === 'clarion-5500' ? 10 : 12;
    return {
      label: `${prefix} ${bandLabel}`,
      min: -geqRange,
      max: geqRange,
      defaultValue: 0,
      unit: 'dB',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:echoEnabled') {
    return {
      label: 'MM30 · Echo ON/OFF',
      min: 0,
      max: 1,
      defaultValue: 0,
      unit: '',
      stepCurve: true,
      valueLabels: ['OFF', 'ON'],
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:echoMode') {
    return {
      label: 'XA-5500 · Echo Mode',
      min: 0,
      max: 2,
      defaultValue: 0,
      unit: '',
      stepCurve: true,
      valueLabels: ['OFF', 'ECHO 1', 'ECHO 2'],
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:echoTime') {
    return {
      label: 'MM30 · Echo Time (BBD)',
      min: 0,
      max: 1,
      defaultValue: 0.45,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:echoDelayMs') {
    return {
      label: 'XA-5500 · Echo Delay',
      min: 40,
      max: 320,
      defaultValue: 145,
      unit: 'ms',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:echoRepeat') {
    return {
      label:
        machineId === 'clarion-5500'
          ? 'XA-5500 · Echo Repeat'
          : machineId === 'yamaha-mt44'
          ? 'MM30 · Echo Repeat'
          : 'Master · Echo Repeat',
      min: 0,
      max: machineId === 'clarion-5500' ? 0.88 : 1,
      defaultValue: 0.35,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:echoLevel') {
    return {
      label:
        machineId === 'clarion-5500'
          ? 'XA-5500 · Echo Level'
          : machineId === 'yamaha-mt44'
          ? 'MM30 · Echo Level'
          : 'Master · Echo Level',
      min: 0,
      max: 1,
      defaultValue: 0.4,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:phonesLevel') {
    return {
      label:
        machineId === 'clarion-5500'
          ? 'XD/XA-5500 · Phones Level'
          : machineId === 'cutec-mr402'
          ? 'Monitor · PHONES Level'
          : 'Master · Phones Level',
      min: 0,
      max: 1,
      defaultValue: 0.7,
      unit: '',
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'master:insertChainBypass') {
    return {
      label: 'Master · Cadena Insert Bypass',
      min: 0,
      max: 1,
      defaultValue: 0,
      unit: '',
      stepCurve: true,
      valueLabels: ['ACTIVO', 'BYPASS'],
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target.startsWith('master:fxBusBypass:')) {
    const busId = target.slice('master:fxBusBypass:'.length);
    return {
      label: `Master · ${busId === 'fx-bus-1' ? 'FX A' : 'FX B'} Bypass`,
      min: 0,
      max: 1,
      defaultValue: 0,
      unit: '',
      stepCurve: true,
      valueLabels: ['ACTIVO', 'BYPASS'],
      group: 'master',
      groupLabel: 'Sección Master',
    };
  }
  if (target === 'auxReturn:gain') {
    return {
      label: machineId === 'fostex-250' ? 'RCV 1-2 (AUX Return)' : 'AUX Return Gain',
      min: 0,
      max: 1,
      defaultValue: 0,
      unit: '',
      group: 'return',
      groupLabel: 'Retornos de Efectos',
    };
  }
  if (target.startsWith('monmix:')) {
    const parts = target.split(':');
    const trk = Math.max(1, Math.min(4, Number(parts[1]) || 1));
    const p = parts[2];
    if (p === 'pan') {
      return {
        label: `MONMIX Pista ${trk} · Pan`,
        min: -1,
        max: 1,
        defaultValue: 0,
        unit: '',
        group: 'monmix',
        groupLabel: 'Fostex X-15 MONMIX',
      };
    }
    return {
      label: `MONMIX Pista ${trk} · Nivel`,
      min: 0,
      max: 1,
      defaultValue: 0.7,
      unit: '',
      group: 'monmix',
      groupLabel: 'Fostex X-15 MONMIX',
    };
  }
  if (target.startsWith('return:')) {
    const parts = target.split(':');
    const retId = parts[1];
    const p = parts[2];
    const ret = routingConfig?.returns.find((r) => r.id === retId);
    const retLabel = ret?.label ?? (retId === 'return-1' ? 'RTN 1 · FX A' : retId === 'return-2' ? 'RTN 2 · FX B' : retId);
    if (p === 'pan') {
      return { label: `${retLabel} · Pan`, min: -1, max: 1, defaultValue: 0, unit: '', group: 'return', groupLabel: 'Retornos de Efectos' };
    }
    if (p === 'mute') {
      return { label: `${retLabel} · Mute`, min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true, group: 'return', groupLabel: 'Retornos de Efectos' };
    }
    if (p === 'solo') {
      return { label: `${retLabel} · Solo`, min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true, group: 'return', groupLabel: 'Retornos de Efectos' };
    }
    if (p === 'chainBypassed') {
      return { label: `${retLabel} · Bypass`, min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true, group: 'return', groupLabel: 'Retornos de Efectos' };
    }
    return { label: `${retLabel} · Nivel`, min: 0, max: 1.5, defaultValue: 1, unit: '', group: 'return', groupLabel: 'Retornos de Efectos' };
  }
  if (target.startsWith('bus:')) {
    const parts = target.split(':');
    const busId = parts[1];
    const p = parts[2];
    const bus = routingConfig?.buses.find((b) => b.id === busId);
    const busLabel = bus?.label ?? busId;
    if (p === 'pan') {
      return { label: `${busLabel} · Pan`, min: -1, max: 1, defaultValue: 0, unit: '', group: 'return', groupLabel: 'Buses y Retornos' };
    }
    if (p === 'muted') {
      return { label: `${busLabel} · Mute`, min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true, group: 'return', groupLabel: 'Buses y Retornos' };
    }
    if (p === 'chainBypassed') {
      return { label: `${busLabel} · Bypass`, min: 0, max: 1, defaultValue: 0, unit: '', stepCurve: true, group: 'return', groupLabel: 'Buses y Retornos' };
    }
    return { label: `${busLabel} · Nivel`, min: 0, max: 1.5, defaultValue: 1, unit: '', group: 'return', groupLabel: 'Buses y Retornos' };
  }
  if (target.startsWith('fx:')) {
    const firstColon = target.indexOf(':');
    const secondColon = target.indexOf(':', firstColon + 1);
    const slotId = target.slice(firstColon + 1, secondColon);
    const paramKey = target.slice(secondColon + 1);
    const slot = routingConfig?.processorSlots.find((s) => s.id === slotId);
    const desc = slot ? getProcessorDescriptor(slot.processorType) : null;
    const slotTitle = slot ? `${slot.label} (${desc?.name ?? slot.processorType})` : slotId;
    if (paramKey === 'bypass') {
      return {
        label: `${slotTitle} · Bypass`,
        min: 0,
        max: 1,
        defaultValue: 0,
        unit: '',
        stepCurve: true,
        valueLabels: ['ACTIVO', 'BYPASS'],
        group: 'fx',
        groupLabel: 'Procesadores e Insertos',
      };
    }
    const spec = desc?.params.find((p) => p.key === paramKey);
    if (spec) {
      const isStep = Boolean(spec.valueLabels && spec.valueLabels.length > 0);
      return {
        label: `${slotTitle} · ${spec.label}`,
        min: spec.min,
        max: spec.max,
        defaultValue: spec.defaultValue,
        unit: spec.unit,
        stepCurve: isStep,
        interpolation: resolveAutomationInterpolation({
          unit: spec.unit,
          min: spec.min,
          max: spec.max,
          stepCurve: isStep,
        }),
        valueLabels: spec.valueLabels,
        group: 'fx',
        groupLabel: 'Procesadores e Insertos',
      };
    }
    return {
      label: `${slotTitle} · ${paramKey}`,
      min: 0,
      max: 1,
      defaultValue: 0.5,
      unit: '',
      interpolation: 'linear',
      group: 'fx',
      groupLabel: 'Procesadores e Insertos',
    };
  }

  // Channel target
  const parts = target.split(':');
  const chNum = Number(parts[1]) || 1;
  const param = (parts[2] as ChannelAutomationParam) || 'fader';
  const base = CHANNEL_PARAM_META[param] ?? CHANNEL_PARAM_META.fader;

  // Apply genuine hardware bounds when context is provided
  let min = base.min;
  let max = base.max;
  let defaultValue = base.defaultValue;
  let labelSuffix = base.label;
  let stepCurve = base.stepCurve;
  let valueLabels = base.valueLabels;

  const resolvedPre = hardwareConfig
    ? resolvePreampModuleConfig(channelPreampModelId ?? hardwareConfig.identity.machineId, hardwareConfig.preamp).config
    : undefined;
  const resolvedEq = hardwareConfig
    ? resolveEqualizerModuleConfig(channelEqModelId ?? hardwareConfig.identity.machineId, hardwareConfig.equalizer).config
    : undefined;

  if (param === 'trimDb' && resolvedPre) {
    min = 0;
    max = resolvedPre.trimRangeDb.value;
    defaultValue = 0;
  } else if (param === 'eqLowMidGainDb' && resolvedEq) {
    max = resolvedEq.gainRangeDb.value;
    min = -max;
    if (resolvedEq.topology === 'two-band-shelving') {
      const lowHz = Math.round(resolvedEq.lowShelfCornerHz?.value ?? 100);
      labelSuffix = `Bass (${lowHz} Hz)`;
    } else if (resolvedEq.topology === 'two-band-bass-treble') {
      const lowHz = Math.round(resolvedEq.lowShelfCornerHz?.value ?? 100);
      labelSuffix = `Bass (${lowHz} Hz)`;
    } else if (resolvedEq.topology === 'two-band-shelf-peak') {
      const lowHz = Math.round(resolvedEq.lowShelfCornerHz?.value ?? 300);
      labelSuffix = `Low (${lowHz} Hz)`;
    }
  } else if (param === 'eqMidHighGainDb' && resolvedEq) {
    max = resolvedEq.gainRangeDb.value;
    min = -max;
    if (resolvedEq.topology === 'single-band-high-shelf') {
      labelSuffix = 'TONE (10 kHz)';
    } else if (resolvedEq.topology === 'two-band-shelving') {
      const hiKhz = Math.round((resolvedEq.highShelfCornerHz?.value ?? 10000) / 1000);
      labelSuffix = `Treble (${hiKhz} kHz)`;
    } else if (resolvedEq.topology === 'two-band-bass-treble') {
      const hiKhz = Math.round((resolvedEq.highShelfCornerHz?.value ?? 10000) / 1000);
      labelSuffix = `Treble (${hiKhz} kHz)`;
    } else if (resolvedEq.topology === 'two-band-shelf-peak') {
      const hiKhz = Math.round((resolvedEq.highPeakCenterHz?.value ?? 4000) / 1000);
      labelSuffix = `High (${hiKhz} kHz)`;
    }
  } else if (param === 'eqHighGainDb' && resolvedEq) {
    max = resolvedEq.gainRangeDb.value;
    min = -max;
  } else if (param === 'eqLowMidFreqHz' && resolvedEq) {
    min = resolvedEq.lowMidMinHz.value;
    max = resolvedEq.lowMidMaxHz.value;
    defaultValue = Math.round((min + max) * 0.5);
  } else if (param === 'eqMidHighFreqHz' && resolvedEq) {
    min = resolvedEq.midHighMinHz.value;
    max = resolvedEq.midHighMaxHz.value;
    defaultValue = Math.round((min + max) * 0.5);
  } else if (param === 'auxGain') {
    if (machineId === 'yamaha-mt44') labelSuffix = 'Echo Send';
    else if (machineId === 'fostex-250') labelSuffix = 'AUX Buss';
  } else if (param === 'xaEffectAssign') {
    labelSuffix = 'Effect Assign';
    stepCurve = true;
    valueLabels = ['OFF', 'EFF'];
  } else if (machineId === 'cutec-mr402') {
    if (param === 'fader') {
      labelSuffix = 'RECORD LEVEL (45 mm)';
      defaultValue = 0.7;
    } else if (param === 'tapeCueGain') {
      labelSuffix = 'OUTPUT LEVEL';
      defaultValue = 0.75;
    }
  }

  return {
    label: `CH ${chNum} · ${labelSuffix}`,
    min,
    max,
    defaultValue,
    unit: base.unit,
    stepCurve,
    interpolation: resolveAutomationInterpolation({
      unit: base.unit,
      min,
      max,
      stepCurve,
      interpolation: base.interpolation,
    }),
    valueLabels,
    group: 'channel',
    groupLabel: `Canal ${chNum}`,
  };
}

export function clampAutomationValue(
  target: AutomationTargetKey,
  value: number,
  routingConfig?: UniversalRoutingGraphConfig | null,
  hardwareConfig?: PortastudioHardwareConfig | null,
  channelEqModelId?: MachineId | null,
  channelPreampModelId?: MachineId | null
): number {
  const desc = describeAutomationTarget(
    target,
    routingConfig,
    hardwareConfig,
    channelEqModelId,
    channelPreampModelId
  );
  if (!Number.isFinite(value)) return desc.defaultValue;
  const clamped = Math.max(desc.min, Math.min(desc.max, value));
  if (desc.stepCurve) {
    return Math.round(clamped);
  }
  return clamped;
}

export function listAutomatableTargetsForSession(
  session: Tascam244Session,
  hardwareConfig: PortastudioHardwareConfig
): ListedAutomationTarget[] {
  const machineId = hardwareConfig.identity.machineId;
  const controls = hardwareConfig.controls;
  const routing = session.universalRouting;
  const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';
  const chCount = Math.min(controls.channelCount, session.mixer.channels.length);
  const out: ListedAutomationTarget[] = [];

  const pushTarget = (
    target: AutomationTargetKey,
    eqModelId?: MachineId | null,
    preModelId?: MachineId | null
  ) => {
    out.push({
      target,
      meta: describeAutomationTarget(target, routing, hardwareConfig, eqModelId, preModelId),
    });
  };

  for (let i = 0; i < chCount; i++) {
    const ch = session.mixer.channels[i];
    const chNum = i + 1;
    const eqId = ch.eqModelId ?? machineId;
    const preId = ch.preampModelId ?? machineId;
    const eqCfg = resolveEqualizerModuleConfig(eqId, hardwareConfig.equalizer).config;
    const isParametricEq = eqCfg.topology === 'two-band-parametric';
    const isSingleTone = eqCfg.topology === 'single-band-high-shelf';

    if (machineId === 'fostex-x15') {
      // Fostex X-15 Ch A / Ch B: Fader, Trim, Bass/Treble (or swapped parametric), NO pan/mute/solo/aux
      pushTarget(makeChannelAutomationTarget(chNum, 'fader'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'trimDb'), eqId, preId);
      if (!isSingleTone) {
        pushTarget(makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'), eqId, preId);
        if (isParametricEq) {
          pushTarget(makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'), eqId, preId);
        }
      }
      pushTarget(makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'), eqId, preId);
      if (isParametricEq) {
        pushTarget(makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'), eqId, preId);
      }
      continue;
    }
    if (machineId === 'cutec-mr402') {
      // CUTEC MR402: RECORD LEVEL (45 mm), OUTPUT LEVEL, PAN + envíos FX universales; sin EQ, Trim, Mute, Solo ni Aux hardware
      pushTarget(makeChannelAutomationTarget(chNum, 'fader'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'tapeCueGain'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'pan'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendA'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendB'), eqId, preId);
      continue;
    }

    // Standard channel strip controls per hardware model
    pushTarget(makeChannelAutomationTarget(chNum, 'fader'), eqId, preId);
    pushTarget(makeChannelAutomationTarget(chNum, 'pan'), eqId, preId);
    pushTarget(makeChannelAutomationTarget(chNum, 'mute'), eqId, preId);
    // Yamaha MM30 channel strips have MUTE only (no hardware SOLO button)
    if (machineId !== 'yamaha-mt44') {
      pushTarget(makeChannelAutomationTarget(chNum, 'solo'), eqId, preId);
    }

    const isLineBOnly = Boolean(
      controls.hasLineBInputs && controls.lineBChannelNumbers?.includes(chNum)
    );
    if (isLineBOnly) {
      pushTarget(makeChannelAutomationTarget(chNum, 'lineBGain'), eqId, preId);
    }
    pushTarget(makeChannelAutomationTarget(chNum, 'trimDb'), eqId, preId);

    // EQ parameters strictly matching active EQ hardware topology
    if (!isSingleTone) {
      pushTarget(makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'), eqId, preId);
      if (isParametricEq) {
        pushTarget(makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'), eqId, preId);
      }
    }
    pushTarget(makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'), eqId, preId);
    if (isParametricEq) {
      pushTarget(makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'), eqId, preId);
    }

    // Machine-specific AUX / Echo / Monitor / Cue / Bus assign
    if (machineId === 'yamaha-mt44') {
      pushTarget(makeChannelAutomationTarget(chNum, 'auxGain'), eqId, preId); // Echo Send
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendA'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendB'), eqId, preId);
    } else if (machineId === 'clarion-5500') {
      pushTarget(makeChannelAutomationTarget(chNum, 'xaEffectAssign'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'monitorLevel'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendA'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendB'), eqId, preId);
    } else if (controls.hasChannelBus12Off34Switch) {
      // Fostex 250: AUX BUSS (post fixed) + MONMIX + BUS ASSIGN 1-2 / OFF / 3-4
      pushTarget(makeChannelAutomationTarget(chNum, 'auxGain'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'monmixLevel'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'busAssignGroup'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendA'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendB'), eqId, preId);
    } else {
      // TEAC 144 / TASCAM 244 / TASCAM 246
      pushTarget(makeChannelAutomationTarget(chNum, 'auxMode'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'auxGain'), eqId, preId);
      if (!isMonoAux) {
        pushTarget(makeChannelAutomationTarget(chNum, 'auxPan'), eqId, preId);
      }
      if ((controls.auxSendCount ?? 1) >= 2) {
        pushTarget(makeChannelAutomationTarget(chNum, 'aux2Mode'), eqId, preId);
        pushTarget(makeChannelAutomationTarget(chNum, 'aux2Gain'), eqId, preId);
        if (!isMonoAux) {
          pushTarget(makeChannelAutomationTarget(chNum, 'aux2Pan'), eqId, preId);
        }
      }
      if (controls.hasDedicatedTapeCueMixer && chNum <= controls.trackCount) {
        pushTarget(makeChannelAutomationTarget(chNum, 'tapeCueGain'), eqId, preId);
        pushTarget(makeChannelAutomationTarget(chNum, 'tapeCuePan'), eqId, preId);
      }
      if ((controls.trackAssignButtonCount ?? 2) === 4) {
        pushTarget(makeChannelAutomationTarget(chNum, 'pgmAssign0'), eqId, preId);
        pushTarget(makeChannelAutomationTarget(chNum, 'pgmAssign1'), eqId, preId);
        pushTarget(makeChannelAutomationTarget(chNum, 'pgmAssign2'), eqId, preId);
        pushTarget(makeChannelAutomationTarget(chNum, 'pgmAssign3'), eqId, preId);
      } else {
        pushTarget(makeChannelAutomationTarget(chNum, 'busLAssign'), eqId, preId);
        pushTarget(makeChannelAutomationTarget(chNum, 'busRAssign'), eqId, preId);
      }
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendA'), eqId, preId);
      pushTarget(makeChannelAutomationTarget(chNum, 'fxSendB'), eqId, preId);
    }
  }

  // Fostex X-15 4-track MONMIX
  if (machineId === 'fostex-x15') {
    for (let t = 1; t <= 4; t++) {
      pushTarget(`monmix:${t}:gain`);
      pushTarget(`monmix:${t}:pan`);
    }
  }

  // Returns (hardware auxReturn + Universal FX Returns)
  if (
    machineId !== 'fostex-x15' &&
    machineId !== 'yamaha-mt44' &&
    machineId !== 'clarion-5500' &&
    machineId !== 'cutec-mr402'
  ) {
    pushTarget('auxReturn:gain');
  }
  if (machineId !== 'fostex-x15' && routing?.returns) {
    for (const ret of routing.returns) {
      pushTarget(`return:${ret.id}:volume`);
      pushTarget(`return:${ret.id}:pan`);
      pushTarget(`return:${ret.id}:mute`);
      pushTarget(`return:${ret.id}:solo`);
      pushTarget(`return:${ret.id}:chainBypassed`);
    }
  }

  // Master section & machine-specific master processors
  if (machineId !== 'fostex-x15') {
    pushTarget('master:fader');
  }
  if (controls.hasDualAuxIn) {
    pushTarget('master:auxIn1Level');
    pushTarget('master:auxIn2Level');
  }
  if (machineId === 'yamaha-mt44') {
    pushTarget('master:mm30AuxInLevel');
    pushTarget('master:graphicEqEnabled');
    for (let b = 0; b < 7; b++) {
      pushTarget(`master:graphicEqBand:${b}`);
    }
    pushTarget('master:echoEnabled');
    pushTarget('master:echoTime');
    pushTarget('master:echoRepeat');
    pushTarget('master:echoLevel');
  } else if (machineId === 'clarion-5500') {
    pushTarget('master:graphicEqEnabled');
    for (let b = 0; b < 7; b++) {
      pushTarget(`master:graphicEqBand:${b}`);
    }
    pushTarget('master:echoMode');
    pushTarget('master:echoDelayMs');
    pushTarget('master:echoRepeat');
    pushTarget('master:echoLevel');
  }
  pushTarget('master:phonesLevel');
  if (machineId !== 'fostex-x15') {
    pushTarget('master:insertChainBypass');
    pushTarget('master:fxBusBypass:fx-bus-1');
    pushTarget('master:fxBusBypass:fx-bus-2');
  }

  // Active Insert & Parallel FX Slots (real parameters from UniversalProcessorCatalog)
  if (routing?.processorSlots) {
    for (const slot of routing.processorSlots) {
      if (!slot || slot.processorType === 'bypass') continue;
      const desc = getProcessorDescriptor(slot.processorType);
      pushTarget(`fx:${slot.id}:bypass`);
      for (const spec of desc.params) {
        pushTarget(`fx:${slot.id}:${spec.key}`);
      }
    }
  }

  return out;
}

export function isAutomationTargetSupportedForSession(
  target: AutomationTargetKey,
  session: Tascam244Session,
  hardwareConfig: PortastudioHardwareConfig
): boolean {
  if (!isValidAutomationTargetKey(target)) return false;

  const machineId = hardwareConfig.identity.machineId;
  const controls = hardwareConfig.controls;
  const routing = session.universalRouting;

  if (target.startsWith('ch:')) {
    const c1 = target.indexOf(':');
    const c2 = target.indexOf(':', c1 + 1);
    if (c1 <= 0 || c2 <= c1 + 1) return false;
    const chNum = Number(target.slice(c1 + 1, c2));
    const chCount = Math.min(controls.channelCount, session.mixer.channels.length);
    if (!Number.isInteger(chNum) || chNum < 1 || chNum > chCount) return false;
    const ch = session.mixer.channels[chNum - 1];
    if (!ch) return false;
    const param = target.slice(c2 + 1) as ChannelAutomationParam;
    const eqId = ch.eqModelId ?? machineId;
    const eqCfg = resolveEqualizerModuleConfig(eqId, hardwareConfig.equalizer).config;
    const isParametricEq = eqCfg.topology === 'two-band-parametric';
    const isSingleTone = eqCfg.topology === 'single-band-high-shelf';
    const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';

    if (machineId === 'fostex-x15') {
      if (param === 'fader' || param === 'trimDb' || param === 'eqMidHighGainDb') return true;
      if (param === 'eqLowMidGainDb') return !isSingleTone;
      if (param === 'eqLowMidFreqHz') return !isSingleTone && isParametricEq;
      if (param === 'eqMidHighFreqHz') return isParametricEq;
      return false;
    }
    if (machineId === 'cutec-mr402') {
      return (
        param === 'fader' ||
        param === 'tapeCueGain' ||
        param === 'pan' ||
        param === 'fxSendA' ||
        param === 'fxSendB'
      );
    }

    switch (param) {
      case 'fader':
      case 'pan':
      case 'mute':
      case 'trimDb':
      case 'eqMidHighGainDb':
        return true;
      case 'solo':
        return machineId !== 'yamaha-mt44';
      case 'lineBGain':
        return Boolean(
          controls.hasLineBInputs && controls.lineBChannelNumbers?.includes(chNum)
        );
      case 'eqLowMidGainDb':
        return !isSingleTone;
      case 'eqLowMidFreqHz':
        return !isSingleTone && isParametricEq;
      case 'eqMidHighFreqHz':
        return isParametricEq;
      case 'fxSendA':
      case 'fxSendB':
        return true;
      case 'auxGain':
        return machineId !== 'clarion-5500';
      case 'xaEffectAssign':
      case 'monitorLevel':
        return machineId === 'clarion-5500';
      case 'monmixLevel':
      case 'busAssignGroup':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          Boolean(controls.hasChannelBus12Off34Switch)
        );
      case 'auxMode':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          !controls.hasChannelBus12Off34Switch
        );
      case 'auxPan':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          !controls.hasChannelBus12Off34Switch &&
          !isMonoAux
        );
      case 'aux2Mode':
      case 'aux2Gain':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          !controls.hasChannelBus12Off34Switch &&
          (controls.auxSendCount ?? 1) >= 2
        );
      case 'aux2Pan':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          !controls.hasChannelBus12Off34Switch &&
          (controls.auxSendCount ?? 1) >= 2 &&
          !isMonoAux
        );
      case 'tapeCueGain':
      case 'tapeCuePan':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          !controls.hasChannelBus12Off34Switch &&
          Boolean(controls.hasDedicatedTapeCueMixer) &&
          chNum <= controls.trackCount
        );
      case 'pgmAssign0':
      case 'pgmAssign1':
      case 'pgmAssign2':
      case 'pgmAssign3':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          !controls.hasChannelBus12Off34Switch &&
          (controls.trackAssignButtonCount ?? 2) === 4
        );
      case 'busLAssign':
      case 'busRAssign':
        return (
          machineId !== 'yamaha-mt44' &&
          machineId !== 'clarion-5500' &&
          !controls.hasChannelBus12Off34Switch &&
          (controls.trackAssignButtonCount ?? 2) !== 4
        );
      default:
        return false;
    }
  }

  if (target.startsWith('monmix:')) {
    if (machineId !== 'fostex-x15') return false;
    const c2 = target.lastIndexOf(':');
    const t = Number(target.slice('monmix:'.length, c2));
    const sub = target.slice(c2 + 1);
    return Number.isInteger(t) && t >= 1 && t <= 4 && (sub === 'gain' || sub === 'pan');
  }

  if (target === 'auxReturn:gain') {
    return (
      machineId !== 'fostex-x15' &&
      machineId !== 'yamaha-mt44' &&
      machineId !== 'clarion-5500' &&
      machineId !== 'cutec-mr402'
    );
  }

  if (target.startsWith('return:')) {
    if (machineId === 'fostex-x15' || !routing?.returns) return false;
    const c2 = target.lastIndexOf(':');
    const retId = target.slice('return:'.length, c2);
    const sub = target.slice(c2 + 1);
    if (
      sub !== 'volume' &&
      sub !== 'pan' &&
      sub !== 'mute' &&
      sub !== 'solo' &&
      sub !== 'chainBypassed'
    ) {
      return false;
    }
    return routing.returns.some((r) => r.id === retId);
  }

  if (target.startsWith('master:')) {
    if (target === 'master:phonesLevel') return true;
    if (target === 'master:fader') return machineId !== 'fostex-x15';
    if (target === 'master:auxIn1Level' || target === 'master:auxIn2Level') {
      return Boolean(controls.hasDualAuxIn);
    }
    if (target === 'master:insertChainBypass') return machineId !== 'fostex-x15';
    if (target === 'master:fxBusBypass:fx-bus-1' || target === 'master:fxBusBypass:fx-bus-2') {
      return machineId !== 'fostex-x15';
    }
    if (target === 'master:graphicEqEnabled' || target.startsWith('master:graphicEqBand:')) {
      return machineId === 'yamaha-mt44' || machineId === 'clarion-5500';
    }
    if (target === 'master:echoRepeat' || target === 'master:echoLevel') {
      return machineId === 'yamaha-mt44' || machineId === 'clarion-5500';
    }
    if (
      target === 'master:mm30AuxInLevel' ||
      target === 'master:echoEnabled' ||
      target === 'master:echoTime'
    ) {
      return machineId === 'yamaha-mt44';
    }
    if (target === 'master:echoMode' || target === 'master:echoDelayMs') {
      return machineId === 'clarion-5500';
    }
    return false;
  }

  if (target.startsWith('fx:')) {
    if (!routing?.processorSlots) return false;
    const c2 = target.lastIndexOf(':');
    const slotId = target.slice('fx:'.length, c2);
    const paramKey = target.slice(c2 + 1);
    const slot = routing.processorSlots.find((s) => s && s.id === slotId);
    if (!slot || slot.processorType === 'bypass') return false;
    if (paramKey === 'bypass') return true;
    const desc = getProcessorDescriptor(slot.processorType);
    return desc.params.some((spec) => spec.key === paramKey);
  }

  return false;
}

export function getEffectiveAutomationMode(
  state: CaseAutomationState,
  target: AutomationTargetKey,
  laneOverride?: AutomationLane
): { enabled: boolean; mode: AutomationMode } {
  if (!state.enabled) {
    return { enabled: false, mode: 'off' };
  }
  const chNum = parseChannelNumberFromTarget(target);
  const chCfg = chNum !== null ? state.channelConfigs?.[String(chNum)] : undefined;
  if (chCfg && chCfg.enabled === false) {
    return { enabled: false, mode: 'off' };
  }
  const lane = laneOverride ?? state.lanes.find((l) => l.target === target);
  if (lane?.bypassed) {
    return { enabled: false, mode: 'off' };
  }
  const laneMode = lane?.mode && lane.mode !== 'inherit' ? lane.mode : null;
  const chMode = chCfg?.mode && chCfg.mode !== 'inherit' ? chCfg.mode : null;
  const resolved = laneMode ?? chMode ?? state.globalMode;
  return { enabled: resolved !== 'off', mode: resolved };
}

export function sanitizeCaseAutomationState(
  raw?: unknown,
  context?: AutomationHardwareContext
): CaseAutomationState {
  if (!raw || typeof raw !== 'object') {
    return createDefaultAutomationState();
  }
  const src = raw as Partial<CaseAutomationState>;
  const mode: AutomationMode =
    src.globalMode === 'off' ||
    src.globalMode === 'read' ||
    src.globalMode === 'write' ||
    src.globalMode === 'touch' ||
    src.globalMode === 'latch'
      ? src.globalMode
      : 'read';

  const touchReturnSeconds =
    typeof src.touchReturnSeconds === 'number' && Number.isFinite(src.touchReturnSeconds)
      ? Math.max(0.02, Math.min(4.0, src.touchReturnSeconds))
      : DEFAULT_TOUCH_RETURN_SECONDS;

  const channelConfigs: Record<string, AutomationChannelConfig> = {};
  if (src.channelConfigs && typeof src.channelConfigs === 'object') {
    for (const [k, cfg] of Object.entries(src.channelConfigs)) {
      if (!cfg || typeof cfg !== 'object') continue;
      const cMode =
        cfg.mode === 'inherit' ||
        cfg.mode === 'off' ||
        cfg.mode === 'read' ||
        cfg.mode === 'write' ||
        cfg.mode === 'touch' ||
        cfg.mode === 'latch'
          ? cfg.mode
          : 'inherit';
      channelConfigs[k] = {
        enabled: cfg.enabled !== false,
        mode: cMode,
      };
    }
  }

  const touchReleaseGlides: Record<string, AutomationTouchGlide> = {};
  if (src.touchReleaseGlides && typeof src.touchReleaseGlides === 'object') {
    for (const [k, g] of Object.entries(src.touchReleaseGlides)) {
      if (
        g &&
        typeof g === 'object' &&
        Number.isFinite(g.startMeters) &&
        Number.isFinite(g.endMeters) &&
        Number.isFinite(g.fromValue) &&
        g.endMeters > g.startMeters
      ) {
        touchReleaseGlides[k] = {
          startMeters: g.startMeters,
          endMeters: g.endMeters,
          fromValue: g.fromValue,
        };
      }
    }
  }

  const hasHwContext = Boolean(context?.hardwareConfig);
  const lanes: AutomationLane[] = [];
  const seenTargets = new Set<string>();
  if (Array.isArray(src.lanes)) {
    for (const rawLane of src.lanes) {
      if (!rawLane || typeof rawLane !== 'object') continue;
      const target = rawLane.target;
      if (typeof target !== 'string' || !isValidAutomationTargetKey(target)) {
        continue;
      }
      if (seenTargets.has(target)) continue;
      seenTargets.add(target);

      const { eqModelId, preModelId } = resolveChannelModuleIdsForTarget(target, context);
      const desc = describeAutomationTarget(
        target,
        context?.routingConfig ?? context?.session?.universalRouting,
        context?.hardwareConfig,
        eqModelId,
        preModelId
      );
      const min = hasHwContext
        ? desc.min
        : typeof rawLane.min === 'number' && Number.isFinite(rawLane.min)
        ? rawLane.min
        : desc.min;
      const max = hasHwContext
        ? desc.max
        : typeof rawLane.max === 'number' && Number.isFinite(rawLane.max)
        ? Math.max(min + 1e-6, rawLane.max)
        : desc.max;
      const stepCurve =
        rawLane.stepCurve !== undefined ? Boolean(rawLane.stepCurve) : desc.stepCurve;

      const cleanPoints: AutomationPoint[] = [];
      if (Array.isArray(rawLane.points)) {
        for (const p of rawLane.points) {
          if (!p || typeof p !== 'object') continue;
          const pos = Number(p.positionMeters);
          const val = Number(p.value);
          if (!Number.isFinite(pos) || pos < 0 || !Number.isFinite(val)) continue;
          const clamped = Math.max(min, Math.min(max, val));
          cleanPoints.push({
            id: typeof p.id === 'string' && p.id ? p.id : `pt-${cleanPoints.length}`,
            positionMeters: pos,
            value: stepCurve ? Math.round(clamped) : clamped,
          });
        }
      }
      cleanPoints.sort((a, b) => a.positionMeters - b.positionMeters);

      const laneMode =
        rawLane.mode === 'inherit' ||
        rawLane.mode === 'off' ||
        rawLane.mode === 'read' ||
        rawLane.mode === 'write' ||
        rawLane.mode === 'touch' ||
        rawLane.mode === 'latch'
          ? rawLane.mode
          : 'inherit';

      const unit = typeof rawLane.unit === 'string' && rawLane.unit ? rawLane.unit : desc.unit;
      const interpolation = resolveAutomationInterpolation({
        unit,
        min,
        max,
        stepCurve,
        interpolation:
          rawLane.interpolation === 'linear' ||
          rawLane.interpolation === 'logarithmic' ||
          rawLane.interpolation === 'step'
            ? rawLane.interpolation
            : desc.interpolation,
      });

      lanes.push({
        id: typeof rawLane.id === 'string' && rawLane.id ? rawLane.id : `lane-${target}`,
        target,
        label: hasHwContext
          ? desc.label
          : typeof rawLane.label === 'string' && rawLane.label
          ? rawLane.label
          : desc.label,
        min,
        max,
        defaultValue: hasHwContext
          ? desc.defaultValue
          : typeof rawLane.defaultValue === 'number' && Number.isFinite(rawLane.defaultValue)
          ? rawLane.defaultValue
          : desc.defaultValue,
        unit,
        stepCurve,
        interpolation,
        bypassed: Boolean(rawLane.bypassed),
        mode: laneMode,
        points: cleanPoints,
      });
    }
  }

  return {
    version: 1,
    enabled: Boolean(src.enabled),
    globalMode: mode,
    touchReturnSeconds,
    channelConfigs,
    touchedTargets:
      src.touchedTargets && typeof src.touchedTargets === 'object'
        ? { ...src.touchedTargets }
        : {},
    latchedTargets:
      src.latchedTargets && typeof src.latchedTargets === 'object'
        ? { ...src.latchedTargets }
        : {},
    touchReleaseGlides,
    lanes,
  };
}

export function cloneCaseAutomationState(
  state: CaseAutomationState,
  context?: AutomationHardwareContext
): CaseAutomationState {
  return sanitizeCaseAutomationState(state, context);
}

export function isLaneReadingForMode(
  globalEnabled: boolean,
  globalMode: AutomationMode,
  lane: AutomationLane,
  isCurrentlyTouched: boolean,
  channelConfigs?: Readonly<Record<string, AutomationChannelConfig>>,
  isCurrentlyLatched = false
): boolean {
  if (!globalEnabled || lane.bypassed || lane.points.length === 0) return false;
  const chNum = parseChannelNumberFromTarget(lane.target);
  const chCfg = chNum !== null ? channelConfigs?.[String(chNum)] : undefined;
  if (chCfg && chCfg.enabled === false) return false;

  const laneMode = lane.mode && lane.mode !== 'inherit' ? lane.mode : null;
  const chMode = chCfg?.mode && chCfg.mode !== 'inherit' ? chCfg.mode : null;
  const effectiveMode = laneMode ?? chMode ?? globalMode;

  if (effectiveMode === 'off') return false;
  if (effectiveMode === 'write') return false;
  if (effectiveMode === 'touch' && isCurrentlyTouched) return false;
  if (effectiveMode === 'latch' && isCurrentlyLatched) return false;
  return effectiveMode === 'read' || effectiveMode === 'touch' || effectiveMode === 'latch';
}

export function evaluateAutomationLaneAt(
  lane: AutomationLane,
  positionMeters: number,
  glide?: AutomationTouchGlide | null
): number | null {
  const pts = lane.points;
  const n = pts.length;
  if (n === 0) return null;
  const interpKind = resolveAutomationInterpolation(lane);
  let curveVal: number;
  if (n === 1 || positionMeters <= pts[0].positionMeters) {
    curveVal = pts[0].value;
  } else if (positionMeters >= pts[n - 1].positionMeters) {
    curveVal = pts[n - 1].value;
  } else {
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].positionMeters <= positionMeters) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const p0 = pts[lo];
    const p1 = pts[hi];
    if (interpKind === 'step') {
      curveVal = p0.value;
    } else {
      const span = p1.positionMeters - p0.positionMeters;
      if (span <= 1e-7) {
        curveVal = p1.value;
      } else {
        const t = (positionMeters - p0.positionMeters) / span;
        curveVal = interpolateAutomationValue(p0.value, p1.value, t, interpKind);
      }
    }
  }

  if (
    glide &&
    interpKind !== 'step' &&
    positionMeters >= glide.startMeters &&
    positionMeters < glide.endMeters &&
    glide.endMeters > glide.startMeters
  ) {
    const alpha = (positionMeters - glide.startMeters) / (glide.endMeters - glide.startMeters);
    return interpolateAutomationValue(glide.fromValue, curveVal, alpha, interpKind);
  }
  return curveVal;
}

function makePointId(): string {
  return `pt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function upsertAutomationPoint(
  state: CaseAutomationState,
  target: AutomationTargetKey,
  positionMeters: number,
  value: number,
  mergeToleranceMeters = 0.004,
  targetMetaOverride?: Partial<AutomationTargetMeta>,
  context?: AutomationHardwareContext
): CaseAutomationState {
  const cleanPos = Math.max(0, Number.isFinite(positionMeters) ? positionMeters : 0);
  const existingIdx = state.lanes.findIndex((l) => l.target === target);

  if (existingIdx < 0) {
    const { eqModelId, preModelId } = resolveChannelModuleIdsForTarget(target, context);
    const baseDesc = describeAutomationTarget(
      target,
      context?.routingConfig ?? context?.session?.universalRouting,
      context?.hardwareConfig,
      eqModelId,
      preModelId
    );
    const min = targetMetaOverride?.min ?? baseDesc.min;
    const max = targetMetaOverride?.max ?? baseDesc.max;
    const unit = targetMetaOverride?.unit ?? baseDesc.unit;
    const stepCurve = targetMetaOverride?.stepCurve ?? baseDesc.stepCurve;
    const interpolation = resolveAutomationInterpolation({
      unit,
      min,
      max,
      stepCurve,
      interpolation: targetMetaOverride?.interpolation ?? baseDesc.interpolation,
    });
    const rawClamped = Math.max(min, Math.min(max, Number.isFinite(value) ? value : baseDesc.defaultValue));
    const cleanVal = stepCurve ? Math.round(rawClamped) : rawClamped;
    const newLane: AutomationLane = {
      id: `lane-${target}`,
      target,
      label: targetMetaOverride?.label ?? baseDesc.label,
      min,
      max,
      defaultValue: targetMetaOverride?.defaultValue ?? baseDesc.defaultValue,
      unit,
      stepCurve,
      interpolation,
      bypassed: false,
      mode: 'inherit',
      points: [
        {
          id: makePointId(),
          positionMeters: cleanPos,
          value: cleanVal,
        },
      ],
    };
    return {
      ...state,
      lanes: [...state.lanes, newLane],
    };
  }

  const lane = state.lanes[existingIdx];
  const rawClamped = Math.max(lane.min, Math.min(lane.max, Number.isFinite(value) ? value : lane.defaultValue));
  const cleanVal = lane.stepCurve ? Math.round(rawClamped) : rawClamped;
  const nextPoints = lane.points.filter(
    (p) => Math.abs(p.positionMeters - cleanPos) > mergeToleranceMeters
  );
  nextPoints.push({
    id: makePointId(),
    positionMeters: cleanPos,
    value: cleanVal,
  });
  nextPoints.sort((a, b) => a.positionMeters - b.positionMeters);

  const nextLanes = [...state.lanes];
  nextLanes[existingIdx] = {
    ...lane,
    points: nextPoints,
  };
  return {
    ...state,
    lanes: nextLanes,
  };
}

export function moveAutomationPoint(
  state: CaseAutomationState,
  target: AutomationTargetKey,
  pointId: string,
  nextPositionMeters: number,
  nextValue: number
): CaseAutomationState {
  const cleanPos = Math.max(0, Number.isFinite(nextPositionMeters) ? nextPositionMeters : 0);
  const nextLanes = state.lanes.map((lane) => {
    if (lane.target !== target) return lane;
    const clamped = Math.max(lane.min, Math.min(lane.max, Number.isFinite(nextValue) ? nextValue : lane.defaultValue));
    const finalVal = lane.stepCurve ? Math.round(clamped) : clamped;
    const updated = lane.points.map((pt) =>
      pt.id === pointId ? { ...pt, positionMeters: cleanPos, value: finalVal } : pt
    );
    updated.sort((a, b) => a.positionMeters - b.positionMeters);
    return { ...lane, points: updated };
  });
  return {
    ...state,
    lanes: nextLanes,
  };
}

export function removeAutomationPoint(
  state: CaseAutomationState,
  target: AutomationTargetKey,
  pointId: string
): CaseAutomationState {
  const nextLanes = state.lanes.map((lane) =>
    lane.target === target
      ? { ...lane, points: lane.points.filter((p) => p.id !== pointId) }
      : lane
  );
  return {
    ...state,
    lanes: nextLanes,
  };
}

export function clearAutomationLane(
  state: CaseAutomationState,
  target: AutomationTargetKey
): CaseAutomationState {
  const nextGlides = { ...(state.touchReleaseGlides ?? {}) };
  delete nextGlides[target];
  return {
    ...state,
    touchReleaseGlides: nextGlides,
    lanes: state.lanes.filter((l) => l.target !== target),
  };
}

export function copyAutomationSegment(
  lane: AutomationLane,
  startMeters: number,
  endMeters: number
): AutomationSegmentClipboard | null {
  const lo = Math.max(0, Math.min(startMeters, endMeters));
  const hi = Math.max(lo, Math.max(startMeters, endMeters));
  if (hi - lo < 1e-5 || lane.points.length === 0) return null;

  const inside = lane.points.filter((p) => p.positionMeters >= lo - 1e-5 && p.positionMeters <= hi + 1e-5);
  const pts: Array<{ offsetMeters: number; value: number }> = [];

  // Preserve boundary values if no exact point sits on lo/hi so pasted curves stay accurate
  const startVal = evaluateAutomationLaneAt(lane, lo);
  const endVal = evaluateAutomationLaneAt(lane, hi);
  if (startVal !== null && (!inside.length || inside[0].positionMeters - lo > 1e-4)) {
    pts.push({ offsetMeters: 0, value: startVal });
  }
  for (const p of inside) {
    pts.push({ offsetMeters: Math.max(0, p.positionMeters - lo), value: p.value });
  }
  if (endVal !== null && (!inside.length || hi - inside[inside.length - 1].positionMeters > 1e-4)) {
    pts.push({ offsetMeters: hi - lo, value: endVal });
  }
  return {
    sourceTarget: lane.target,
    startMeters: lo,
    endMeters: hi,
    durationMeters: hi - lo,
    points: pts,
  };
}

export function deleteAutomationSegment(
  state: CaseAutomationState,
  target: AutomationTargetKey,
  startMeters: number,
  endMeters: number
): CaseAutomationState {
  const lo = Math.max(0, Math.min(startMeters, endMeters));
  const hi = Math.max(lo, Math.max(startMeters, endMeters));
  const nextLanes = state.lanes.map((lane) => {
    if (lane.target !== target) return lane;
    return {
      ...lane,
      points: lane.points.filter((p) => p.positionMeters < lo - 1e-5 || p.positionMeters > hi + 1e-5),
    };
  });
  return { ...state, lanes: nextLanes };
}

export interface AutomationSegmentCompatibilityResult {
  readonly compatible: boolean;
  readonly reason?: string;
}

export function checkAutomationSegmentCompatibility(
  sourceTarget: AutomationTargetKey,
  destTarget: AutomationTargetKey,
  context?: AutomationHardwareContext
): AutomationSegmentCompatibilityResult {
  const srcMods = resolveChannelModuleIdsForTarget(sourceTarget, context);
  const dstMods = resolveChannelModuleIdsForTarget(destTarget, context);
  const routing = context?.routingConfig ?? context?.session?.universalRouting;
  const hw = context?.hardwareConfig;

  const srcDesc = describeAutomationTarget(
    sourceTarget,
    routing,
    hw,
    srcMods.eqModelId,
    srcMods.preModelId
  );
  const dstDesc = describeAutomationTarget(
    destTarget,
    routing,
    hw,
    dstMods.eqModelId,
    dstMods.preModelId
  );

  const srcStep = Boolean(srcDesc.stepCurve);
  const dstStep = Boolean(dstDesc.stepCurve);
  if (srcStep !== dstStep) {
    return {
      compatible: false,
      reason: `Incompatibilidad de tipo: no se puede copiar entre parámetro discreto (${srcDesc.label}) y continuo (${dstDesc.label}).`,
    };
  }

  if (srcStep) {
    const srcLabels = srcDesc.valueLabels ?? [];
    const dstLabels = dstDesc.valueLabels ?? [];
    if (srcLabels.length !== dstLabels.length) {
      return {
        compatible: false,
        reason: `Estados discretos incompatibles entre ${srcDesc.label} y ${dstDesc.label}.`,
      };
    }
    if (srcLabels.some((lbl, idx) => lbl !== dstLabels[idx])) {
      return {
        compatible: false,
        reason: `Etiquetas de estado incompatibles entre ${srcDesc.label} y ${dstDesc.label}.`,
      };
    }
    return { compatible: true };
  }

  const srcUnit = srcDesc.unit || '';
  const dstUnit = dstDesc.unit || '';
  if (srcUnit !== dstUnit) {
    return {
      compatible: false,
      reason: `Unidades físicas incompatibles (${srcUnit || 'nivel'} → ${dstUnit || 'nivel'}) entre ${srcDesc.label} y ${dstDesc.label}.`,
    };
  }

  const srcBipolar = srcDesc.min < 0 && srcDesc.max > 0;
  const dstBipolar = dstDesc.min < 0 && dstDesc.max > 0;
  if (srcBipolar !== dstBipolar) {
    return {
      compatible: false,
      reason: `Polaridad incompatible (${srcBipolar ? 'bipolar' : 'unipolar'} → ${dstBipolar ? 'bipolar' : 'unipolar'}) entre ${srcDesc.label} y ${dstDesc.label}.`,
    };
  }

  return { compatible: true };
}

export function pasteAutomationSegment(
  state: CaseAutomationState,
  destTarget: AutomationTargetKey,
  segment: AutomationSegmentClipboard,
  destStartMeters: number,
  overwriteRange = true,
  context?: AutomationHardwareContext
): CaseAutomationState {
  const compat = checkAutomationSegmentCompatibility(segment.sourceTarget, destTarget, context);
  if (!compat.compatible) {
    return state;
  }

  const cleanStart = Math.max(0, destStartMeters);
  const cleanEnd = cleanStart + Math.max(0, segment.durationMeters);
  let nextState = overwriteRange
    ? deleteAutomationSegment(state, destTarget, cleanStart, cleanEnd)
    : state;

  const srcMods = resolveChannelModuleIdsForTarget(segment.sourceTarget, context);
  const dstMods = resolveChannelModuleIdsForTarget(destTarget, context);
  const srcDesc = describeAutomationTarget(
    segment.sourceTarget,
    context?.routingConfig ?? context?.session?.universalRouting,
    context?.hardwareConfig,
    srcMods.eqModelId,
    srcMods.preModelId
  );
  const dstDesc = describeAutomationTarget(
    destTarget,
    context?.routingConfig ?? context?.session?.universalRouting,
    context?.hardwareConfig,
    dstMods.eqModelId,
    dstMods.preModelId
  );
  const srcSpan = Math.max(1e-6, srcDesc.max - srcDesc.min);
  const dstSpan = dstDesc.max - dstDesc.min;
  const sameRange =
    Math.abs(srcDesc.min - dstDesc.min) < 1e-6 &&
    Math.abs(srcDesc.max - dstDesc.max) < 1e-6 &&
    Boolean(srcDesc.stepCurve) === Boolean(dstDesc.stepCurve);

  for (const pt of segment.points) {
    const val = sameRange
      ? pt.value
      : dstDesc.min + ((pt.value - srcDesc.min) / srcSpan) * dstSpan;
    nextState = upsertAutomationPoint(
      nextState,
      destTarget,
      cleanStart + pt.offsetMeters,
      val,
      0.001,
      undefined,
      context
    );
  }
  return nextState;
}

export function duplicateAutomationLane(
  state: CaseAutomationState,
  sourceTarget: AutomationTargetKey,
  destTarget: AutomationTargetKey,
  context?: AutomationHardwareContext
): CaseAutomationState {
  const srcLane = state.lanes.find((l) => l.target === sourceTarget);
  if (!srcLane || sourceTarget === destTarget) return state;
  const compat = checkAutomationSegmentCompatibility(sourceTarget, destTarget, context);
  if (!compat.compatible) return state;

  const dstMods = resolveChannelModuleIdsForTarget(destTarget, context);
  const dstDesc = describeAutomationTarget(
    destTarget,
    context?.routingConfig ?? context?.session?.universalRouting,
    context?.hardwareConfig,
    dstMods.eqModelId,
    dstMods.preModelId
  );
  const srcSpan = Math.max(1e-6, srcLane.max - srcLane.min);
  const dstSpan = dstDesc.max - dstDesc.min;
  const sameBounds =
    Math.abs(srcLane.min - dstDesc.min) < 1e-6 &&
    Math.abs(srcLane.max - dstDesc.max) < 1e-6 &&
    Boolean(srcLane.stepCurve) === Boolean(dstDesc.stepCurve);

  const clonedPoints: AutomationPoint[] = srcLane.points.map((p) => {
    const mapped = sameBounds
      ? p.value
      : dstDesc.min + ((p.value - srcLane.min) / srcSpan) * dstSpan;
    const clamped = Math.max(dstDesc.min, Math.min(dstDesc.max, mapped));
    return {
      id: makePointId(),
      positionMeters: p.positionMeters,
      value: dstDesc.stepCurve ? Math.round(clamped) : clamped,
    };
  });

  const existingIdx = state.lanes.findIndex((l) => l.target === destTarget);
  const nextLane: AutomationLane = {
    id: `lane-${destTarget}`,
    target: destTarget,
    label: dstDesc.label,
    min: dstDesc.min,
    max: dstDesc.max,
    defaultValue: dstDesc.defaultValue,
    unit: dstDesc.unit,
    stepCurve: dstDesc.stepCurve,
    interpolation: resolveAutomationInterpolation(dstDesc),
    bypassed: false,
    mode: srcLane.mode ?? 'inherit',
    points: clonedPoints,
  };

  if (existingIdx < 0) {
    return { ...state, lanes: [...state.lanes, nextLane] };
  }
  const nextLanes = [...state.lanes];
  nextLanes[existingIdx] = nextLane;
  return { ...state, lanes: nextLanes };
}

export function extractCurrentTargetValueFromSession(
  target: AutomationTargetKey,
  session: Tascam244Session,
  hardwareConfig: PortastudioHardwareConfig
): number {
  const machineId = hardwareConfig.identity.machineId;
  const routing = session.universalRouting;

  if (target === 'master:fader') {
    if (machineId === 'cutec-mr402') {
      const cutecExt = session.machineExtensions?.['cutec-mr402'];
      if (cutecExt) return cutecExt.masterFader;
    }
    return session.mixer.masterFader;
  }
  if (target === 'master:auxIn1Level') return session.mixer.auxIn1Level ?? 1;
  if (target === 'master:auxIn2Level') return session.mixer.auxIn2Level ?? 1;
  if (target === 'master:phonesLevel') {
    if (machineId === 'cutec-mr402') {
      const cutecExt = session.machineExtensions?.['cutec-mr402'];
      if (cutecExt) return cutecExt.phonesLevel;
    }
    return session.phonesLevel ?? 0.7;
  }
  if (target === 'master:insertChainBypass') {
    const conn = routing?.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
    );
    return conn?.chainBypassed ? 1 : 0;
  }
  if (target.startsWith('master:fxBusBypass:')) {
    const busId = target.slice('master:fxBusBypass:'.length);
    const bus = routing?.buses.find((b) => b.id === busId);
    return bus?.chainBypassed ? 1 : 0;
  }
  if (machineId === 'yamaha-mt44') {
    const ext = session.machineExtensions?.['yamaha-mt44'];
    const mm30 = ext?.mm30 as Mm30SessionState | undefined;
    if (mm30) {
      if (target === 'master:mm30AuxInLevel') return mm30.auxInLevel;
      if (target === 'master:graphicEqEnabled') return mm30.graphicEqEnabled ? 1 : 0;
      if (target.startsWith('master:graphicEqBand:')) {
        const b = Number(target.slice('master:graphicEqBand:'.length)) || 0;
        return mm30.graphicEqBandsDb[b] ?? 0;
      }
      if (target === 'master:echoEnabled') return mm30.echo.enabled ? 1 : 0;
      if (target === 'master:echoTime') return mm30.echo.time;
      if (target === 'master:echoRepeat') return mm30.echo.repeat;
      if (target === 'master:echoLevel') return mm30.echo.level;
    }
  } else if (machineId === 'clarion-5500') {
    const ext = session.machineExtensions?.['clarion-5500'] as
      | Clarion5500SystemSessionExtension
      | undefined;
    if (ext) {
      if (target === 'master:graphicEqEnabled') return ext.xa5500.graphicEqEnabled ? 1 : 0;
      if (target.startsWith('master:graphicEqBand:')) {
        const b = Number(target.slice('master:graphicEqBand:'.length)) || 0;
        return ext.xa5500.graphicEqBandsDb[b] ?? 0;
      }
      if (target === 'master:echoMode') {
        return ext.xa5500.echo.mode === 'echo-2' ? 2 : ext.xa5500.echo.mode === 'echo-1' ? 1 : 0;
      }
      if (target === 'master:echoDelayMs') return ext.xa5500.echo.delayMs;
      if (target === 'master:echoRepeat') return ext.xa5500.echo.repeat;
      if (target === 'master:echoLevel') return ext.xa5500.echo.level;
    }
  }
  if (target === 'auxReturn:gain') {
    return session.auxReturnGain ?? 0;
  }
  if (target.startsWith('monmix:')) {
    const parts = target.split(':');
    const tr = Math.max(0, Math.min(3, (Number(parts[1]) || 1) - 1));
    const ext = session.machineExtensions?.['fostex-x15'];
    const m = ext?.monmix?.[tr];
    if (m) return parts[2] === 'pan' ? m.pan : m.gain;
  }
  if (target.startsWith('return:')) {
    const parts = target.split(':');
    const ret = routing?.returns.find((r) => r.id === parts[1]);
    if (ret) {
      if (parts[2] === 'pan') return ret.pan;
      if (parts[2] === 'mute') return ret.mute ? 1 : 0;
      if (parts[2] === 'solo') return ret.solo ? 1 : 0;
      if (parts[2] === 'chainBypassed') return ret.chainBypassed ? 1 : 0;
      return ret.volume;
    }
  }
  if (target.startsWith('bus:')) {
    const parts = target.split(':');
    const bus = routing?.buses.find((b) => b.id === parts[1]);
    if (bus) {
      if (parts[2] === 'pan') return bus.pan;
      if (parts[2] === 'muted') return bus.muted ? 1 : 0;
      if (parts[2] === 'chainBypassed') return bus.chainBypassed ? 1 : 0;
      return bus.gain;
    }
  }
  if (target.startsWith('fx:')) {
    const firstColon = target.indexOf(':');
    const secondColon = target.indexOf(':', firstColon + 1);
    const slotId = target.slice(firstColon + 1, secondColon);
    const paramKey = target.slice(secondColon + 1);
    const slot = routing?.processorSlots.find((s) => s.id === slotId);
    if (slot) {
      if (paramKey === 'bypass') return slot.bypassed ? 1 : 0;
      if (typeof slot.params[paramKey] === 'number') return slot.params[paramKey];
    }
  }
  if (target.startsWith('ch:')) {
    const parts = target.split(':');
    const idx = (Number(parts[1]) || 1) - 1;
    const param = parts[2] as ChannelAutomationParam;
    const ch = session.mixer.channels[idx];
    if (ch) {
      switch (param) {
        case 'fader':
          if (machineId === 'cutec-mr402') {
            return session.machineExtensions?.['cutec-mr402']?.channels[idx]?.recordLevel ?? ch.fader;
          }
          return ch.fader;
        case 'pan':
          if (machineId === 'cutec-mr402') {
            return session.machineExtensions?.['cutec-mr402']?.channels[idx]?.pan ?? ch.pan;
          }
          return ch.pan;
        case 'mute':
          return ch.mute ? 1 : 0;
        case 'solo':
          return ch.solo ? 1 : 0;
        case 'trimDb':
          return ch.trimDb;
        case 'lineBGain':
          return ch.lineBGain ?? 0;
        case 'auxGain':
          return ch.auxGain;
        case 'auxPan':
          return ch.auxPan;
        case 'auxMode':
          return ch.auxMode === 'pre' ? 1 : ch.auxMode === 'post' ? 2 : 0;
        case 'aux2Gain':
          return ch.aux2Gain ?? 0;
        case 'aux2Pan':
          return ch.aux2Pan ?? 0;
        case 'aux2Mode':
          return ch.aux2Mode === 'pre' ? 1 : ch.aux2Mode === 'post' ? 2 : 0;
        case 'eqLowMidGainDb':
          return ch.eqLowMidGainDb;
        case 'eqLowMidFreqHz':
          return ch.eqLowMidFreqHz;
        case 'eqMidHighGainDb':
          return ch.eqMidHighGainDb;
        case 'eqMidHighFreqHz':
          return ch.eqMidHighFreqHz;
        case 'eqHighGainDb':
          return ch.eqHighGainDb ?? 0;
        case 'eqHighFreqHz':
          return ch.eqHighFreqHz ?? 8000;
        case 'tapeCueGain':
          if (machineId === 'cutec-mr402') {
            return session.machineExtensions?.['cutec-mr402']?.channels[idx]?.outputLevel ?? ch.tapeCueGain;
          }
          return ch.tapeCueGain;
        case 'tapeCuePan':
          return ch.tapeCuePan;
        case 'monmixLevel':
          return ch.monmixLevel ?? 0;
        case 'monitorLevel':
          if (machineId === 'clarion-5500') {
            return session.machineExtensions?.['clarion-5500']?.xa5500?.channels[idx]?.monitorLevel ?? 0;
          }
          return ch.monitorLevel ?? 0;
        case 'busAssignGroup':
          return ch.busAssignGroup === '1-2' ? 1 : ch.busAssignGroup === '3-4' ? 2 : 0;
        case 'busLAssign':
          return ch.busLAssign === 1 ? 1 : ch.busLAssign === 3 ? 2 : 0;
        case 'busRAssign':
          return ch.busRAssign === 2 ? 1 : ch.busRAssign === 4 ? 2 : 0;
        case 'pgmAssign0':
          return ch.pgmAssign?.[0] ? 1 : 0;
        case 'pgmAssign1':
          return ch.pgmAssign?.[1] ? 1 : 0;
        case 'pgmAssign2':
          return ch.pgmAssign?.[2] ? 1 : 0;
        case 'pgmAssign3':
          return ch.pgmAssign?.[3] ? 1 : 0;
        case 'xaEffectAssign':
          return session.machineExtensions?.['clarion-5500']?.xa5500?.channels[idx]?.effectAssign
            ? 1
            : 0;
        case 'fxSendA': {
          const c = routing?.connections.find(
            (x) => x.type === 'send' && x.sourceNodeId === `ch-${idx + 1}` && x.destinationNodeId === 'fx-bus-1'
          );
          return c && c.enabled ? c.params.gain : 0;
        }
        case 'fxSendB': {
          const c = routing?.connections.find(
            (x) => x.type === 'send' && x.sourceNodeId === `ch-${idx + 1}` && x.destinationNodeId === 'fx-bus-2'
          );
          return c && c.enabled ? c.params.gain : 0;
        }
      }
    }
  }
  return describeAutomationTarget(target, routing, hardwareConfig).defaultValue;
}

function parseDynamicDescriptor(target: AutomationTargetKey): {
  kind: number;
  arg0: number;
  arg1: number;
  str0: string;
  str1: string;
} | null {
  if (target.startsWith('ch:')) {
    const parts = target.split(':');
    if (parts.length !== 3) return null;
    const chIdx = (Number(parts[1]) || 1) - 1;
    const code = CH_EXT_PARAM_MAP[parts[2] as ExtendedChannelAutomationParam];
    if (code === undefined || chIdx < 0 || chIdx >= AUTOMATION_SLOT_MAX_CHANNELS) return null;
    return { kind: DYN_KIND_CH_EXT, arg0: chIdx, arg1: code, str0: '', str1: '' };
  }
  if (target.startsWith('monmix:')) {
    const parts = target.split(':');
    const trIdx = (Number(parts[1]) || 1) - 1;
    if (trIdx < 0 || trIdx >= 4) return null;
    return {
      kind: DYN_KIND_MONMIX,
      arg0: trIdx,
      arg1: parts[2] === 'pan' ? 1 : 0,
      str0: '',
      str1: '',
    };
  }
  if (target.startsWith('return:')) {
    const parts = target.split(':');
    if (parts.length !== 3) return null;
    const sub =
      parts[2] === 'pan'
        ? RETURN_PARAM_PAN
        : parts[2] === 'mute'
        ? RETURN_PARAM_MUTE
        : parts[2] === 'solo'
        ? RETURN_PARAM_SOLO
        : parts[2] === 'chainBypassed'
        ? RETURN_PARAM_CHAIN_BYPASSED
        : RETURN_PARAM_VOLUME;
    return { kind: DYN_KIND_RETURN, arg0: sub, arg1: 0, str0: parts[1], str1: '' };
  }
  if (target.startsWith('bus:')) {
    const parts = target.split(':');
    if (parts.length !== 3) return null;
    const sub =
      parts[2] === 'pan'
        ? BUS_PARAM_PAN
        : parts[2] === 'muted'
        ? BUS_PARAM_MUTED
        : parts[2] === 'chainBypassed'
        ? BUS_PARAM_CHAIN_BYPASSED
        : BUS_PARAM_GAIN;
    return { kind: DYN_KIND_BUS_STATE, arg0: sub, arg1: 0, str0: parts[1], str1: '' };
  }
  if (target.startsWith('fx:')) {
    const first = target.indexOf(':');
    const second = target.indexOf(':', first + 1);
    const slotId = target.slice(first + 1, second);
    const paramKey = target.slice(second + 1);
    if (paramKey === 'bypass') {
      return { kind: DYN_KIND_FX_SLOT_BYPASS, arg0: 0, arg1: 0, str0: slotId, str1: '' };
    }
    return { kind: DYN_KIND_FX_SLOT_PARAM, arg0: 0, arg1: 0, str0: slotId, str1: paramKey };
  }
  if (target.startsWith('master:')) {
    if (target === 'master:auxIn1Level') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_AUX_IN_1, arg1: 0, str0: '', str1: '' };
    if (target === 'master:auxIn2Level') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_AUX_IN_2, arg1: 0, str0: '', str1: '' };
    if (target === 'master:mm30AuxInLevel') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_MM30_AUX_IN, arg1: 0, str0: '', str1: '' };
    if (target === 'master:graphicEqEnabled') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_GRAPHIC_EQ_ENABLED, arg1: 0, str0: '', str1: '' };
    if (target.startsWith('master:graphicEqBand:')) {
      return {
        kind: DYN_KIND_MASTER_EXT,
        arg0: MASTER_EXT_GRAPHIC_EQ_BAND,
        arg1: Math.max(0, Math.min(6, Number(target.slice('master:graphicEqBand:'.length)) || 0)),
        str0: '',
        str1: '',
      };
    }
    if (target === 'master:echoEnabled') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_ECHO_ENABLED, arg1: 0, str0: '', str1: '' };
    if (target === 'master:echoMode') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_ECHO_MODE, arg1: 0, str0: '', str1: '' };
    if (target === 'master:echoTime') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_ECHO_TIME, arg1: 0, str0: '', str1: '' };
    if (target === 'master:echoDelayMs') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_ECHO_DELAY_MS, arg1: 0, str0: '', str1: '' };
    if (target === 'master:echoRepeat') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_ECHO_REPEAT, arg1: 0, str0: '', str1: '' };
    if (target === 'master:echoLevel') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_ECHO_LEVEL, arg1: 0, str0: '', str1: '' };
    if (target === 'master:phonesLevel') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_PHONES_LEVEL, arg1: 0, str0: '', str1: '' };
    if (target === 'master:insertChainBypass') return { kind: DYN_KIND_MASTER_EXT, arg0: MASTER_EXT_INSERT_CHAIN_BYPASS, arg1: 0, str0: '', str1: '' };
    if (target.startsWith('master:fxBusBypass:')) {
      return {
        kind: DYN_KIND_MASTER_EXT,
        arg0: MASTER_EXT_FX_BUS_BYPASS,
        arg1: 0,
        str0: target.slice('master:fxBusBypass:'.length),
        str1: '',
      };
    }
  }
  return null;
}

/**
 * Zero-allocation flat typed-array automation curve evaluator executed inside
 * both the real-time AudioWorklet / ScriptProcessor DSP kernel and offline mixdown.
 * Evaluating by physical `positionMeters` preserves bit-deterministic parity regardless
 * of buffer block sizes, tape speed variations, or pitch controls.
 */
export class AutomationCurveEvaluator {
  private hasActiveLanesFlag = false;
  private activeLaneCount = 0;

  // Fixed legacy slots (0..97) for zero-overhead fast path
  // Interpolation codes: 0 = linear, 1 = step, 2 = logarithmic
  private readonly laneSlotIds = new Int16Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneStartOffset = new Int32Array(AUTOMATION_TOTAL_SLOTS);
  private readonly lanePointCount = new Int32Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneStepFlag = new Uint8Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneInterpKind = new Uint8Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneCursor = new Int32Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneHasGlide = new Uint8Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneGlideStart = new Float64Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneGlideEnd = new Float64Array(AUTOMATION_TOTAL_SLOTS);
  private readonly laneGlideFrom = new Float64Array(AUTOMATION_TOTAL_SLOTS);

  // Dynamic extended lanes (FX slots, returns, EQ freq, solo, MONMIX, GEQ, Echo, sends, etc.)
  private dynCap = 64;
  public dynamicLaneCount = 0;
  private dynStartOffset = new Int32Array(64);
  private dynPointCount = new Int32Array(64);
  private dynStepFlag = new Uint8Array(64);
  private dynInterpKind = new Uint8Array(64);
  private dynCursor = new Int32Array(64);
  private dynHasGlide = new Uint8Array(64);
  private dynGlideStart = new Float64Array(64);
  private dynGlideEnd = new Float64Array(64);
  private dynGlideFrom = new Float64Array(64);

  public dynamicTargets: string[] = [];
  public dynamicKinds = new Uint8Array(64);
  public dynamicArg0 = new Int16Array(64);
  public dynamicArg1 = new Int16Array(64);
  public dynamicStr0: string[] = [];
  public dynamicStr1: string[] = [];
  public dynamicValues = new Float64Array(64);
  public dynamicActiveMask = new Uint8Array(64);

  // Growable flat point tables rebuilt ONLY when configuration changes (outside audio hot loop)
  private pointPositions = new Float64Array(512);
  private pointValues = new Float64Array(512);

  // Output flat state buffers read inside sample loop
  public readonly values = new Float64Array(AUTOMATION_TOTAL_SLOTS);
  public readonly activeMask = new Uint8Array(AUTOMATION_TOTAL_SLOTS);

  private ensureDynCapacity(needed: number): void {
    if (needed <= this.dynCap) return;
    const nextCap = Math.max(needed, this.dynCap * 2);
    this.dynCap = nextCap;
    this.dynStartOffset = new Int32Array(nextCap);
    this.dynPointCount = new Int32Array(nextCap);
    this.dynStepFlag = new Uint8Array(nextCap);
    this.dynInterpKind = new Uint8Array(nextCap);
    this.dynCursor = new Int32Array(nextCap);
    this.dynHasGlide = new Uint8Array(nextCap);
    this.dynGlideStart = new Float64Array(nextCap);
    this.dynGlideEnd = new Float64Array(nextCap);
    this.dynGlideFrom = new Float64Array(nextCap);
    this.dynamicKinds = new Uint8Array(nextCap);
    this.dynamicArg0 = new Int16Array(nextCap);
    this.dynamicArg1 = new Int16Array(nextCap);
    this.dynamicValues = new Float64Array(nextCap);
    this.dynamicActiveMask = new Uint8Array(nextCap);
  }

  public loadState(state?: CaseAutomationState | null): void {
    this.activeLaneCount = 0;
    this.dynamicLaneCount = 0;
    this.hasActiveLanesFlag = false;
    this.activeMask.fill(0);
    this.dynamicActiveMask.fill(0);
    this.dynamicTargets.length = 0;
    this.dynamicStr0.length = 0;
    this.dynamicStr1.length = 0;

    if (!state || !state.enabled || state.lanes.length === 0) {
      return;
    }

    const touched = state.touchedTargets ?? {};
    const latched = state.latchedTargets ?? {};
    const glides = state.touchReleaseGlides ?? {};
    let totalPoints = 0;
    let dynNeeded = 0;

    for (let i = 0; i < state.lanes.length; i++) {
      const lane = state.lanes[i];
      if (
        !isLaneReadingForMode(
          state.enabled,
          state.globalMode,
          lane,
          Boolean(touched[lane.target]),
          state.channelConfigs,
          Boolean(latched[lane.target])
        )
      ) {
        continue;
      }
      totalPoints += lane.points.length;
      if (getAutomationSlotIndex(lane.target) < 0) {
        dynNeeded++;
      }
    }
    if (totalPoints === 0) return;

    this.ensureDynCapacity(dynNeeded);
    if (this.pointPositions.length < totalPoints) {
      const nextCap = Math.max(512, totalPoints * 2);
      this.pointPositions = new Float64Array(nextCap);
      this.pointValues = new Float64Array(nextCap);
    }

    let cursorOffset = 0;
    for (let i = 0; i < state.lanes.length; i++) {
      const lane = state.lanes[i];
      if (
        !isLaneReadingForMode(
          state.enabled,
          state.globalMode,
          lane,
          Boolean(touched[lane.target]),
          state.channelConfigs,
          Boolean(latched[lane.target])
        )
      ) {
        continue;
      }

      const glide = glides[lane.target];
      const hasValidGlide = Boolean(
        glide &&
          !lane.stepCurve &&
          glide.endMeters > glide.startMeters &&
          Number.isFinite(glide.fromValue)
      );

      const resolvedInterp = resolveAutomationInterpolation(lane);
      const interpCode = resolvedInterp === 'step' ? 1 : resolvedInterp === 'logarithmic' ? 2 : 0;

      const slot = getAutomationSlotIndex(lane.target);
      if (slot >= 0) {
        const laneIdx = this.activeLaneCount;
        this.laneSlotIds[laneIdx] = slot;
        this.laneStartOffset[laneIdx] = cursorOffset;
        this.lanePointCount[laneIdx] = lane.points.length;
        this.laneStepFlag[laneIdx] = interpCode === 1 ? 1 : 0;
        this.laneInterpKind[laneIdx] = interpCode;
        this.laneCursor[laneIdx] = 0;
        if (hasValidGlide && glide) {
          this.laneHasGlide[laneIdx] = 1;
          this.laneGlideStart[laneIdx] = glide.startMeters;
          this.laneGlideEnd[laneIdx] = glide.endMeters;
          this.laneGlideFrom[laneIdx] = glide.fromValue;
        } else {
          this.laneHasGlide[laneIdx] = 0;
        }
        this.activeLaneCount += 1;
      } else {
        const desc = parseDynamicDescriptor(lane.target);
        if (!desc) continue;
        const dIdx = this.dynamicLaneCount;
        this.dynStartOffset[dIdx] = cursorOffset;
        this.dynPointCount[dIdx] = lane.points.length;
        this.dynStepFlag[dIdx] = interpCode === 1 ? 1 : 0;
        this.dynInterpKind[dIdx] = interpCode;
        this.dynCursor[dIdx] = 0;
        if (hasValidGlide && glide) {
          this.dynHasGlide[dIdx] = 1;
          this.dynGlideStart[dIdx] = glide.startMeters;
          this.dynGlideEnd[dIdx] = glide.endMeters;
          this.dynGlideFrom[dIdx] = glide.fromValue;
        } else {
          this.dynHasGlide[dIdx] = 0;
        }
        this.dynamicTargets[dIdx] = lane.target;
        this.dynamicKinds[dIdx] = desc.kind;
        this.dynamicArg0[dIdx] = desc.arg0;
        this.dynamicArg1[dIdx] = desc.arg1;
        this.dynamicStr0[dIdx] = desc.str0;
        this.dynamicStr1[dIdx] = desc.str1;
        this.dynamicLaneCount += 1;
      }

      for (let p = 0; p < lane.points.length; p++) {
        this.pointPositions[cursorOffset + p] = lane.points[p].positionMeters;
        this.pointValues[cursorOffset + p] = lane.points[p].value;
      }
      cursorOffset += lane.points.length;
    }

    this.hasActiveLanesFlag = this.activeLaneCount > 0 || this.dynamicLaneCount > 0;
  }

  public hasActiveLanes(): boolean {
    return this.hasActiveLanesFlag;
  }

  public hasDynamicLanes(): boolean {
    return this.dynamicLaneCount > 0;
  }

  public evaluateAtPosition(positionMeters: number): void {
    if (!this.hasActiveLanesFlag) return;

    const posArr = this.pointPositions;
    const valArr = this.pointValues;

    // 1. Legacy fast slots 0..97
    const count = this.activeLaneCount;
    for (let i = 0; i < count; i++) {
      const slot = this.laneSlotIds[i];
      const base = this.laneStartOffset[i];
      const len = this.lanePointCount[i];
      const interpCode = this.laneInterpKind[i];
      this.activeMask[slot] = 1;

      let curveVal: number;
      if (len === 1 || positionMeters <= posArr[base]) {
        this.laneCursor[i] = 0;
        curveVal = valArr[base];
      } else {
        const last = base + len - 1;
        if (positionMeters >= posArr[last]) {
          this.laneCursor[i] = len - 2;
          curveVal = valArr[last];
        } else {
          let idx = this.laneCursor[i];
          if (idx < 0 || idx >= len - 1) idx = 0;
          if (posArr[base + idx] > positionMeters) {
            let lo = 0;
            let hi = len - 1;
            while (hi - lo > 1) {
              const mid = (lo + hi) >> 1;
              if (posArr[base + mid] <= positionMeters) {
                lo = mid;
              } else {
                hi = mid;
              }
            }
            idx = lo;
          } else {
            while (idx < len - 2 && posArr[base + idx + 1] <= positionMeters) {
              idx += 1;
            }
          }
          this.laneCursor[i] = idx;

          const p0Pos = posArr[base + idx];
          const p0Val = valArr[base + idx];
          if (interpCode === 1 || this.laneStepFlag[i] !== 0) {
            curveVal = p0Val;
          } else {
            const p1Pos = posArr[base + idx + 1];
            const p1Val = valArr[base + idx + 1];
            const span = p1Pos - p0Pos;
            if (span <= 1e-7) {
              curveVal = p1Val;
            } else {
              const t = (positionMeters - p0Pos) / span;
              curveVal =
                interpCode === 2 && p0Val > 0 && p1Val > 0
                  ? p0Val * Math.pow(p1Val / p0Val, t)
                  : p0Val + (p1Val - p0Val) * t;
            }
          }
        }
      }

      if (this.laneHasGlide[i] !== 0 && interpCode !== 1) {
        const gs = this.laneGlideStart[i];
        const ge = this.laneGlideEnd[i];
        if (positionMeters >= gs && positionMeters < ge) {
          const alpha = (positionMeters - gs) / (ge - gs);
          const gFrom = this.laneGlideFrom[i];
          curveVal =
            interpCode === 2 && gFrom > 0 && curveVal > 0
              ? gFrom * Math.pow(curveVal / gFrom, alpha)
              : gFrom + (curveVal - gFrom) * alpha;
        }
      }
      this.values[slot] = curveVal;
    }

    // 2. Dynamic extended lanes
    const dCount = this.dynamicLaneCount;
    for (let i = 0; i < dCount; i++) {
      const base = this.dynStartOffset[i];
      const len = this.dynPointCount[i];
      const interpCode = this.dynInterpKind[i];
      this.dynamicActiveMask[i] = 1;

      let curveVal: number;
      if (len === 1 || positionMeters <= posArr[base]) {
        this.dynCursor[i] = 0;
        curveVal = valArr[base];
      } else {
        const last = base + len - 1;
        if (positionMeters >= posArr[last]) {
          this.dynCursor[i] = len - 2;
          curveVal = valArr[last];
        } else {
          let idx = this.dynCursor[i];
          if (idx < 0 || idx >= len - 1) idx = 0;
          if (posArr[base + idx] > positionMeters) {
            let lo = 0;
            let hi = len - 1;
            while (hi - lo > 1) {
              const mid = (lo + hi) >> 1;
              if (posArr[base + mid] <= positionMeters) {
                lo = mid;
              } else {
                hi = mid;
              }
            }
            idx = lo;
          } else {
            while (idx < len - 2 && posArr[base + idx + 1] <= positionMeters) {
              idx += 1;
            }
          }
          this.dynCursor[i] = idx;

          const p0Pos = posArr[base + idx];
          const p0Val = valArr[base + idx];
          if (interpCode === 1 || this.dynStepFlag[i] !== 0) {
            curveVal = p0Val;
          } else {
            const p1Pos = posArr[base + idx + 1];
            const p1Val = valArr[base + idx + 1];
            const span = p1Pos - p0Pos;
            if (span <= 1e-7) {
              curveVal = p1Val;
            } else {
              const t = (positionMeters - p0Pos) / span;
              curveVal =
                interpCode === 2 && p0Val > 0 && p1Val > 0
                  ? p0Val * Math.pow(p1Val / p0Val, t)
                  : p0Val + (p1Val - p0Val) * t;
            }
          }
        }
      }

      if (this.dynHasGlide[i] !== 0 && interpCode !== 1) {
        const gs = this.dynGlideStart[i];
        const ge = this.dynGlideEnd[i];
        if (positionMeters >= gs && positionMeters < ge) {
          const alpha = (positionMeters - gs) / (ge - gs);
          const gFrom = this.dynGlideFrom[i];
          curveVal =
            interpCode === 2 && gFrom > 0 && curveVal > 0
              ? gFrom * Math.pow(curveVal / gFrom, alpha)
              : gFrom + (curveVal - gFrom) * alpha;
        }
      }
      this.dynamicValues[i] = curveVal;
    }
  }
}
