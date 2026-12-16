import {
  type AutomationMode,
  type AutomationTargetKey,
  describeAutomationTarget,
  type ListedAutomationTarget,
} from '../session/CaseAutomation';

export type CaseMidiChannelControlParam =
  | 'fader'
  | 'pan'
  | 'mute'
  | 'solo'
  | 'auxGain'
  | 'aux2Gain'
  | 'trim'
  | 'eqLowMidGainDb'
  | 'eqMidHighGainDb'
  | 'recArmed';

export type CaseMidiControlTarget =
  | 'transport:play'
  | 'transport:stop'
  | 'transport:pause'
  | 'transport:rewind'
  | 'transport:fast-forward'
  | 'transport:zero-return'
  | 'transport:record'
  | 'transport:punch'
  | 'master:fader'
  | 'auxReturn:gain'
  | 'phones:level'
  | 'automation:toggle-enabled'
  | 'automation:cycle-mode'
  | `automation:mode:${AutomationMode}`
  | 'channel:select-prev'
  | 'channel:select-next'
  | `channel:select:${number}`
  | 'bank:prev'
  | 'bank:next'
  | `selected-ch:${CaseMidiChannelControlParam}`
  | `bank-ch:${number}:${CaseMidiChannelControlParam}`
  | `ch:${number}:${CaseMidiChannelControlParam}`
  | `param:${AutomationTargetKey}`;

export type CaseMidiMessageType = 'cc' | 'note' | 'pitch-bend';

export type CaseMidiCcEncoding =
  | 'absolute'
  | 'relative-twos-comp'
  | 'relative-binary-offset'
  | 'relative-sign-bit';

export type CaseMidiCalibrationCurve =
  | 'linear'
  | 'logarithmic'
  | 'exponential'
  | 'center-detent';

export type CaseMidiTakeoverMode = 'immediate' | 'pickup';

export type CaseMidiValueResolution = '7bit' | '14bit';

export interface CaseMidiCalibrationConfig {
  /** Lower physical travel threshold in [0..1] mapped to output minNormalized (dead-bottom trim). */
  readonly inputMin?: number;
  /** Upper physical travel threshold in [0..1] mapped to output maxNormalized (dead-top trim). */
  readonly inputMax?: number;
  /** Output lower bound in [0..1] (e.g. clamp fader floor). */
  readonly minNormalized?: number;
  /** Output upper bound in [0..1] (e.g. limit max level). */
  readonly maxNormalized?: number;
  /** Symmetric deadzone width around 0.5 center in [0..0.25]. */
  readonly centerDeadzone?: number;
  /** Reverse control polarity (1 - x, or negate delta for relative encoders). */
  readonly invert?: boolean;
  /** Response transfer curve across calibrated travel. */
  readonly curve?: CaseMidiCalibrationCurve;
  /** Overrides global takeover preference to prevent jumps when hardware differs from DSP value. */
  readonly takeoverMode?: CaseMidiTakeoverMode;
  /** Effective bit resolution metadata. */
  readonly resolution?: CaseMidiValueResolution;
  /** Relative step increment per encoder detent when ccEncoding is relative. */
  readonly relativeStepScale?: number;
}

export interface CaseMidiMappingEntry {
  readonly id: string;
  /** CC number (0..127) for 'cc' mappings, or fallback note number for 'note' mappings. */
  readonly cc: number;
  /** Optional LSB CC number (typically cc + 32) for 14-bit high-resolution CC pairs. */
  readonly ccLsb?: number;
  /** Optional explicit MIDI note number (0..127) when messageType === 'note'. */
  readonly note?: number;
  /** MIDI message type. Defaults to 'cc' for backward compatibility. */
  readonly messageType?: CaseMidiMessageType;
  /** Absolute or relative rotary encoder decoding. Defaults to 'absolute'. */
  readonly ccEncoding?: CaseMidiCcEncoding;
  /** Optional MIDI channel (0..15). undefined matches any channel. */
  readonly channel?: number;
  readonly target: CaseMidiControlTarget;
  readonly label: string;
  readonly mode: 'continuous' | 'toggle-on-high' | 'trigger-on-high' | 'momentary';
  /** Travel calibration, curve, resolution, and pickup configuration. */
  readonly calibration?: CaseMidiCalibrationConfig;
  /** Enables bidirectional LED / motorized fader feedback on this mapping. */
  readonly feedbackEnabled?: boolean;
}

export interface CaseMidiDeviceSummary {
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string;
  readonly state: 'connected' | 'disconnected';
  readonly type?: 'input' | 'output';
  readonly version?: string;
  readonly fingerprint?: string;
}

export interface CaseMidiOutputPortLike {
  readonly id: string;
  readonly name?: string | null;
  readonly manufacturer?: string | null;
  readonly state?: string;
  readonly version?: string | null;
  send: (data: number[] | Uint8Array, timestamp?: number) => void;
}

export interface CaseMidiInputPortLike {
  readonly id: string;
  readonly name?: string | null;
  readonly manufacturer?: string | null;
  readonly state?: string;
  readonly version?: string | null;
  onmidimessage: ((ev: { data: Uint8Array | null }) => void) | null;
}

export interface CaseMidiControllerCapabilities {
  readonly supports14BitCc?: boolean;
  readonly supportsRelativeEncoders?: boolean;
  readonly supportsPitchBend?: boolean;
  readonly supportsLedFeedback?: boolean;
  readonly supportsMotorizedFaders?: boolean;
  readonly supportsTouchFaders?: boolean;
}

export interface CaseMidiDeviceProfile {
  readonly id: string;
  readonly name: string;
  readonly manufacturerPattern?: string;
  readonly deviceNamePattern?: string;
  readonly bankSize?: number;
  readonly supportsFeedback?: boolean;
  readonly capabilities?: CaseMidiControllerCapabilities;
  readonly description?: string;
  readonly mappings: readonly CaseMidiMappingEntry[];
}

export interface CaseMidiAssignableTargetDescriptor {
  readonly target: CaseMidiControlTarget;
  readonly label: string;
  readonly group:
    | 'transport'
    | 'channel'
    | 'monmix'
    | 'return'
    | 'master'
    | 'fx'
    | 'automation'
    | 'navigation';
  readonly groupLabel: string;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  readonly unit: string;
  readonly valueType: 'continuous' | 'toggle' | 'trigger' | 'step';
  readonly valueLabels?: readonly string[];
  readonly interpolation?: 'linear' | 'logarithmic' | 'step';
}

export interface CaseMidiFeedbackIndicatorStates {
  readonly playing: boolean;
  readonly stopped: boolean;
  readonly paused: boolean;
  readonly recording: boolean;
  readonly punchActive: boolean;
  readonly automationEnabled: boolean;
  readonly automationMode: AutomationMode;
}

export interface CaseMidiFeedbackStateSnapshot {
  readonly machineId?: string;
  readonly channelCount: number;
  readonly valuesByTarget: Readonly<Record<string, number>>;
  readonly activeAutomationMode: AutomationMode;
  readonly automationEnabled: boolean;
  readonly transportState: string;
  readonly selectedChannelIndex: number;
  readonly bankOffset: number;
  readonly pickupWaitingMappingIds: readonly string[];
  readonly indicatorStates: CaseMidiFeedbackIndicatorStates;
}

export interface CaseMidiControllerStatus {
  readonly supported: boolean;
  readonly active: boolean;
  readonly profileName: string;
  readonly activeProfileId: string;
  readonly profiles: readonly CaseMidiDeviceProfile[];
  readonly inputs: readonly CaseMidiDeviceSummary[];
  readonly outputs: readonly CaseMidiDeviceSummary[];
  readonly selectedInputId: string | 'all' | null;
  readonly selectedOutputId: string | 'all' | null;
  readonly preferredInputFingerprint: string | null;
  readonly preferredOutputFingerprint: string | null;
  readonly matchedDeviceName: string | null;
  readonly feedbackEnabled: boolean;
  readonly defaultTakeoverMode: CaseMidiTakeoverMode;
  readonly autoMatchProfiles: boolean;
  readonly selectedChannelIndex: number;
  readonly bankOffset: number;
  readonly bankSize: number;
  readonly learnTarget: CaseMidiControlTarget | null;
  readonly lastEventLabel: string | null;
  readonly pickupWaitingMappingIds: readonly string[];
  readonly mappings: readonly CaseMidiMappingEntry[];
  readonly sysexEnabled: boolean;
}

export interface CaseMidiPersistedConfig {
  readonly version: 1;
  readonly activeProfileId: string;
  readonly profiles: readonly CaseMidiDeviceProfile[];
  readonly mappings: readonly CaseMidiMappingEntry[];
  readonly selectedInputId: string | 'all' | null;
  readonly selectedOutputId: string | 'all' | null;
  readonly preferredInputFingerprint: string | null;
  readonly preferredOutputFingerprint: string | null;
  readonly feedbackEnabled: boolean;
  readonly defaultTakeoverMode: CaseMidiTakeoverMode;
  readonly bankSize: number;
  readonly autoMatchProfiles: boolean;
  readonly customMappingsModified: boolean;
}

export interface CaseMidiParameterDescriptor {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  readonly unit: string;
  readonly stepCurve?: boolean;
  readonly interpolation?: 'linear' | 'logarithmic' | 'step';
  readonly valueLabels?: readonly string[];
  readonly group?: 'channel' | 'monmix' | 'return' | 'master' | 'fx';
  readonly groupLabel?: string;
}

export interface CaseMidiEngineActions {
  readonly getChannelCount: () => number;
  readonly getTrackChannelCount?: () => number;
  readonly isChannelRecArmSupported?: (channelIndex: number) => boolean;
  readonly getMachineId?: () => string;
  readonly getHardwareParameterDescriptor?: (
    target: AutomationTargetKey
  ) => CaseMidiParameterDescriptor | null;
  readonly getChannelState: (
    index: number
  ) => {
    fader: number;
    pan: number;
    mute: boolean;
    solo: boolean;
    auxGain: number;
    aux2Gain?: number;
    trimDb: number;
    eqLowMidGainDb: number;
    eqMidHighGainDb: number;
    recArmed: boolean;
  } | null;
  readonly setChannelFader: (index: number, value: number) => void;
  readonly setChannelPan: (index: number, value: number) => void;
  readonly setChannelMute: (index: number, muted: boolean) => void;
  readonly setChannelSolo: (index: number, solo: boolean) => void;
  readonly setChannelAux1: (index: number, value: number) => void;
  readonly setChannelAux2: (index: number, value: number) => void;
  readonly setChannelTrimDb: (index: number, trimDb: number) => void;
  readonly setChannelEqLowGainDb: (index: number, gainDb: number) => void;
  readonly setChannelEqHighGainDb: (index: number, gainDb: number) => void;
  readonly toggleChannelRecArm: (index: number) => void;
  readonly setMasterFader: (value: number) => void;
  readonly setAuxReturnGain: (value: number) => void;
  readonly setPhonesLevel: (value: number) => void;
  readonly setAutomationTouch?: (target: AutomationTargetKey, touched: boolean) => void;
  readonly toggleAutomationEnabled?: () => void;
  readonly cycleAutomationMode?: () => void;
  readonly setAutomationMode?: (mode: AutomationMode) => void;
  readonly getAutomationStateSnapshot?: () => {
    enabled: boolean;
    globalMode: AutomationMode;
  };
  readonly getTransportStateSnapshot?: () => {
    state: 'STOP' | 'PLAY' | 'PAUSE' | 'FF' | 'REW' | 'RECORD';
    punchActive?: boolean;
  };
  readonly listAutomatableTargets?: () => ListedAutomationTarget[];
  readonly isAutomationTargetSupported?: (target: AutomationTargetKey) => boolean;
  readonly getParameterValue?: (target: AutomationTargetKey) => number;
  readonly setParameterValue?: (target: AutomationTargetKey, value: number) => boolean;
  readonly setChannelSelection?: (selectedChannelIndex: number, bankOffset: number) => void;
  readonly play: () => void;
  readonly stop: () => void;
  readonly pause: () => void;
  readonly rewind: () => void;
  readonly fastForward: () => void;
  readonly zeroReturn: () => void;
  readonly startRecord: () => void;
  readonly togglePunch: () => void;
}

/**
 * Default Portastudio MIDI CC mapping layout inspired by classic 4/6-channel cassette console strips:
 * - CC 64: Sustain Pedal Punch-In / Punch-Out
 * - CC 7: Master Fader
 * - CC 12 / 13: AUX Return / Phones Level
 * - CC 16..21: Channel 1..6 Faders
 * - CC 22..27: Channel 1..6 Pans
 * - CC 28..33: Channel 1..6 Mutes
 * - CC 34..39: Channel 1..6 AUX 1 Sends
 * - CC 40..45: Channel 1..6 EQ Low Gain
 * - CC 46..51: Channel 1..6 EQ High Gain
 * - CC 102..108: Transport (Stop / Play / FF / Rew / Zero / Pause / Rec)
 */
export const DEFAULT_PORTASTUDIO_MIDI_MAPPINGS: readonly CaseMidiMappingEntry[] = [
  { id: 'midi-punch', cc: 64, target: 'transport:punch', label: 'Pedal Punch In/Out (CC 64)', mode: 'trigger-on-high' },
  { id: 'midi-master', cc: 7, target: 'master:fader', label: 'Master Fader (CC 7)', mode: 'continuous' },
  { id: 'midi-auxret', cc: 12, target: 'auxReturn:gain', label: 'AUX Return (CC 12)', mode: 'continuous' },
  { id: 'midi-phones', cc: 13, target: 'phones:level', label: 'Phones Level (CC 13)', mode: 'continuous' },
  { id: 'midi-auto-on', cc: 109, target: 'automation:toggle-enabled', label: 'Automatización ON/OFF (CC 109)', mode: 'trigger-on-high' },
  { id: 'midi-auto-mode', cc: 110, target: 'automation:cycle-mode', label: 'Modo Automatización (CC 110)', mode: 'trigger-on-high' },
  { id: 'midi-tr-stop', cc: 102, target: 'transport:stop', label: 'Transporte STOP (CC 102)', mode: 'trigger-on-high' },
  { id: 'midi-tr-play', cc: 103, target: 'transport:play', label: 'Transporte PLAY (CC 103)', mode: 'trigger-on-high' },
  { id: 'midi-tr-ff', cc: 104, target: 'transport:fast-forward', label: 'Transporte FF (CC 104)', mode: 'trigger-on-high' },
  { id: 'midi-tr-rew', cc: 105, target: 'transport:rewind', label: 'Transporte REW (CC 105)', mode: 'trigger-on-high' },
  { id: 'midi-tr-zero', cc: 106, target: 'transport:zero-return', label: 'Zero Return (CC 106)', mode: 'trigger-on-high' },
  { id: 'midi-tr-pause', cc: 107, target: 'transport:pause', label: 'Transporte PAUSE (CC 107)', mode: 'trigger-on-high' },
  { id: 'midi-tr-rec', cc: 108, target: 'transport:record', label: 'Transporte REC (CC 108)', mode: 'trigger-on-high' },
  ...Array.from({ length: 6 }, (_, idx): CaseMidiMappingEntry[] => {
    const ch = idx + 1;
    return [
      { id: `midi-ch${ch}-fader`, cc: 16 + idx, target: `ch:${ch}:fader`, label: `CH ${ch} Fader (CC ${16 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-pan`, cc: 22 + idx, target: `ch:${ch}:pan`, label: `CH ${ch} Pan (CC ${22 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-mute`, cc: 28 + idx, target: `ch:${ch}:mute`, label: `CH ${ch} Mute (CC ${28 + idx})`, mode: 'toggle-on-high' },
      { id: `midi-ch${ch}-aux`, cc: 34 + idx, target: `ch:${ch}:auxGain`, label: `CH ${ch} AUX 1 (CC ${34 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-eqlo`, cc: 40 + idx, target: `ch:${ch}:eqLowMidGainDb`, label: `CH ${ch} EQ Low (CC ${40 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-eqhi`, cc: 46 + idx, target: `ch:${ch}:eqMidHighGainDb`, label: `CH ${ch} EQ High (CC ${46 + idx})`, mode: 'continuous' },
    ];
  }).flat(),
];

export const DEFAULT_CLASSIC_DEVICE_PROFILE: CaseMidiDeviceProfile = {
  id: 'portastudio-classic-cc',
  name: 'Portastudio Console Classic CC + MMC',
  bankSize: 6,
  supportsFeedback: true,
  capabilities: {
    supports14BitCc: true,
    supportsRelativeEncoders: true,
    supportsPitchBend: true,
    supportsLedFeedback: true,
    supportsMotorizedFaders: false,
    supportsTouchFaders: true,
  },
  description: 'Mapa estándar de 6 canales CC + MMC SysEx + Notas Touch 104..110.',
  mappings: DEFAULT_PORTASTUDIO_MIDI_MAPPINGS,
};

export const CASE_FUTURE_CONTROLLER_PROFILE: CaseMidiDeviceProfile = {
  id: 'case-hardware-console-blueprint',
  name: 'C.A.S.E. Hardware Blueprint (Selected Strip + Bank 4)',
  bankSize: 4,
  supportsFeedback: true,
  capabilities: {
    supports14BitCc: true,
    supportsRelativeEncoders: true,
    supportsPitchBend: true,
    supportsLedFeedback: true,
    supportsMotorizedFaders: true,
    supportsTouchFaders: true,
  },
  description:
    'Perfil agnóstico de modelo basado en bancos de 4 tiras + tira seleccionada, faders 14-bit, encoders relativos y LEDs de transporte.',
  mappings: [
    { id: 'hw-tr-stop', cc: 102, messageType: 'note', note: 93, target: 'transport:stop', label: 'Transport STOP (Note 93)', mode: 'trigger-on-high' },
    { id: 'hw-tr-play', cc: 103, messageType: 'note', note: 94, target: 'transport:play', label: 'Transport PLAY (Note 94)', mode: 'trigger-on-high' },
    { id: 'hw-tr-rec', cc: 108, messageType: 'note', note: 95, target: 'transport:record', label: 'Transport REC (Note 95)', mode: 'trigger-on-high' },
    { id: 'hw-tr-rew', cc: 105, messageType: 'note', note: 91, target: 'transport:rewind', label: 'Transport REW (Note 91)', mode: 'trigger-on-high' },
    { id: 'hw-tr-ff', cc: 104, messageType: 'note', note: 92, target: 'transport:fast-forward', label: 'Transport FF (Note 92)', mode: 'trigger-on-high' },
    { id: 'hw-tr-zero', cc: 106, messageType: 'note', note: 96, target: 'transport:zero-return', label: 'Zero Return (Note 96)', mode: 'trigger-on-high' },
    { id: 'hw-tr-punch', cc: 64, messageType: 'cc', target: 'transport:punch', label: 'Punch In/Out Pedal (CC 64)', mode: 'trigger-on-high' },
    { id: 'hw-bank-prev', cc: 58, messageType: 'note', note: 46, target: 'bank:prev', label: 'Bank Prev (Note 46)', mode: 'trigger-on-high' },
    { id: 'hw-bank-next', cc: 59, messageType: 'note', note: 47, target: 'bank:next', label: 'Bank Next (Note 47)', mode: 'trigger-on-high' },
    { id: 'hw-ch-prev', cc: 60, messageType: 'note', note: 48, target: 'channel:select-prev', label: 'Channel Prev (Note 48)', mode: 'trigger-on-high' },
    { id: 'hw-ch-next', cc: 61, messageType: 'note', note: 49, target: 'channel:select-next', label: 'Channel Next (Note 49)', mode: 'trigger-on-high' },
    { id: 'hw-master', cc: 7, ccLsb: 39, messageType: 'cc', target: 'master:fader', label: 'Master Fader 14-bit (CC 7+39)', mode: 'continuous', calibration: { resolution: '14bit' } },
    { id: 'hw-phones', cc: 13, messageType: 'cc', target: 'phones:level', label: 'Phones Level (CC 13)', mode: 'continuous' },
    { id: 'hw-auxret', cc: 12, messageType: 'cc', target: 'auxReturn:gain', label: 'AUX Return (CC 12)', mode: 'continuous' },
    { id: 'hw-sel-trim', cc: 70, messageType: 'cc', ccEncoding: 'relative-twos-comp', target: 'selected-ch:trim', label: 'Selected Trim Enc (CC 70)', mode: 'continuous', calibration: { relativeStepScale: 1 / 64 } },
    { id: 'hw-sel-eqlo', cc: 71, messageType: 'cc', ccEncoding: 'relative-twos-comp', target: 'selected-ch:eqLowMidGainDb', label: 'Selected EQ Low Enc (CC 71)', mode: 'continuous', calibration: { relativeStepScale: 1 / 64 } },
    { id: 'hw-sel-eqhi', cc: 72, messageType: 'cc', ccEncoding: 'relative-twos-comp', target: 'selected-ch:eqMidHighGainDb', label: 'Selected EQ High Enc (CC 72)', mode: 'continuous', calibration: { relativeStepScale: 1 / 64 } },
    ...Array.from({ length: 4 }, (_, idx): CaseMidiMappingEntry[] => {
      const slot = idx + 1;
      return [
        {
          id: `hw-bank${slot}-fader`,
          cc: 16 + idx,
          ccLsb: 48 + idx,
          messageType: 'cc',
          target: `bank-ch:${slot}:fader`,
          label: `Bank Strip ${slot} Fader 14-bit (CC ${16 + idx}+${48 + idx})`,
          mode: 'continuous',
          calibration: { resolution: '14bit' },
        },
        {
          id: `hw-bank${slot}-pan`,
          cc: 24 + idx,
          messageType: 'cc',
          ccEncoding: 'relative-twos-comp',
          target: `bank-ch:${slot}:pan`,
          label: `Bank Strip ${slot} Pan Enc (CC ${24 + idx})`,
          mode: 'continuous',
          calibration: { relativeStepScale: 1 / 64 },
        },
        {
          id: `hw-bank${slot}-mute`,
          cc: 16 + idx,
          messageType: 'note',
          note: 16 + idx,
          target: `bank-ch:${slot}:mute`,
          label: `Bank Strip ${slot} Mute (Note ${16 + idx})`,
          mode: 'toggle-on-high',
        },
        {
          id: `hw-bank${slot}-solo`,
          cc: 8 + idx,
          messageType: 'note',
          note: 8 + idx,
          target: `bank-ch:${slot}:solo`,
          label: `Bank Strip ${slot} Solo (Note ${8 + idx})`,
          mode: 'toggle-on-high',
        },
        {
          id: `hw-bank${slot}-rec`,
          cc: idx,
          messageType: 'note',
          note: idx,
          target: `bank-ch:${slot}:recArmed`,
          label: `Bank Strip ${slot} REC Arm (Note ${idx})`,
          mode: 'toggle-on-high',
        },
      ];
    }).flat(),
  ],
};

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function applyMidiCalibration(
  rawNorm: number,
  calibration?: CaseMidiCalibrationConfig
): number {
  let x = clamp01(rawNorm);
  if (!calibration) return x;

  const inMin = clamp01(calibration.inputMin ?? 0);
  const inMax = Math.max(inMin + 1e-4, clamp01(calibration.inputMax ?? 1));
  x = clamp01((x - inMin) / (inMax - inMin));

  if (calibration.invert) {
    x = 1 - x;
  }

  const deadzone = Math.max(0, Math.min(0.25, calibration.centerDeadzone ?? 0));
  if (deadzone > 0 && Math.abs(x - 0.5) <= deadzone) {
    x = 0.5;
  }

  const curve = calibration.curve ?? 'linear';
  if (curve === 'exponential') {
    x = x * x;
  } else if (curve === 'logarithmic') {
    x = Math.sqrt(x);
  } else if (curve === 'center-detent') {
    const dz = Math.max(0.015, deadzone);
    if (Math.abs(x - 0.5) <= dz) {
      x = 0.5;
    } else if (x < 0.5) {
      x = (x / (0.5 - dz)) * 0.5;
    } else {
      x = 0.5 + ((x - (0.5 + dz)) / (0.5 - dz)) * 0.5;
    }
    x = clamp01(x);
  }

  const outMin = clamp01(calibration.minNormalized ?? 0);
  const outMax = Math.max(outMin, clamp01(calibration.maxNormalized ?? 1));
  return outMin + x * (outMax - outMin);
}

export function invertMidiCalibration(
  outputNorm: number,
  calibration?: CaseMidiCalibrationConfig
): number {
  let y = clamp01(outputNorm);
  if (!calibration) return y;
  const outMin = clamp01(calibration.minNormalized ?? 0);
  const outMax = Math.max(outMin + 1e-6, clamp01(calibration.maxNormalized ?? 1));
  y = clamp01((y - outMin) / (outMax - outMin));

  const deadzone = Math.max(0, Math.min(0.25, calibration.centerDeadzone ?? 0));
  const curve = calibration.curve ?? 'linear';
  if (curve === 'exponential') {
    y = Math.sqrt(y);
  } else if (curve === 'logarithmic') {
    y = y * y;
  } else if (curve === 'center-detent') {
    const dz = Math.max(0.015, deadzone);
    if (Math.abs(y - 0.5) <= 1e-5) {
      y = 0.5;
    } else if (y < 0.5) {
      y = (y / 0.5) * (0.5 - dz);
    } else {
      y = 0.5 + dz + ((y - 0.5) / 0.5) * (0.5 - dz);
    }
    y = clamp01(y);
  }

  if (calibration.invert) {
    y = 1 - y;
  }

  const inMin = clamp01(calibration.inputMin ?? 0);
  const inMax = Math.max(inMin, clamp01(calibration.inputMax ?? 1));
  return clamp01(inMin + y * (inMax - inMin));
}

export function decodeRelativeCcDelta(
  raw7Bit: number,
  encoding: CaseMidiCcEncoding,
  stepScale = 1 / 127
): number {
  const val = raw7Bit & 0x7f;
  if (encoding === 'relative-twos-comp') {
    // 0 = 0, 1..63 = +steps, 64 = 0 (undefined/no-op), 65..127 = -(128 - val) steps
    if (val === 0 || val === 64) return 0;
    const steps = val <= 63 ? val : -(128 - val);
    return steps * stepScale;
  }
  if (encoding === 'relative-binary-offset') {
    // 64 = 0, >64 = +(val - 64), <64 = -(64 - val)
    return (val - 64) * stepScale;
  }
  if (encoding === 'relative-sign-bit') {
    // bit 6 (0x40) = negative sign, lower 6 bits = magnitude
    const mag = val & 0x3f;
    if (mag === 0) return 0;
    const sign = (val & 0x40) !== 0 ? -1 : 1;
    return sign * mag * stepScale;
  }
  return 0;
}

export function buildMidiDeviceFingerprint(
  manufacturer?: string | null,
  name?: string | null
): string {
  const m = (manufacturer ?? 'Genérico').trim().toLowerCase();
  const n = (name ?? 'Dispositivo MIDI').trim().toLowerCase();
  return `${m}::${n}`;
}

function inferMappingMode(target: CaseMidiControlTarget): CaseMidiMappingEntry['mode'] {
  if (
    target.startsWith('transport:') ||
    target.startsWith('automation:') ||
    target.startsWith('channel:') ||
    target.startsWith('bank:')
  ) {
    return 'trigger-on-high';
  }
  if (target.endsWith(':mute') || target.endsWith(':solo') || target.endsWith(':recArmed')) {
    return 'toggle-on-high';
  }
  if (target.startsWith('param:')) {
    const rawTarget = target.slice('param:'.length) as AutomationTargetKey;
    const meta = describeAutomationTarget(rawTarget);
    if (meta.stepCurve) {
      return meta.max - meta.min <= 1.001 ? 'toggle-on-high' : 'trigger-on-high';
    }
  }
  return 'continuous';
}

function cloneCalibration(
  cal?: CaseMidiCalibrationConfig
): CaseMidiCalibrationConfig | undefined {
  return cal ? { ...cal } : undefined;
}

function cloneMapping(m: CaseMidiMappingEntry): CaseMidiMappingEntry {
  return {
    ...m,
    messageType: m.messageType ?? 'cc',
    ...(m.calibration ? { calibration: cloneCalibration(m.calibration) } : {}),
  };
}

function cloneProfile(p: CaseMidiDeviceProfile): CaseMidiDeviceProfile {
  return {
    ...p,
    ...(p.capabilities ? { capabilities: { ...p.capabilities } } : {}),
    mappings: p.mappings.map(cloneMapping),
  };
}

const CHANNEL_CONTROL_TO_AUTOMATION_PARAM: Readonly<
  Partial<Record<CaseMidiChannelControlParam, string>>
> = {
  fader: 'fader',
  pan: 'pan',
  mute: 'mute',
  solo: 'solo',
  auxGain: 'auxGain',
  aux2Gain: 'aux2Gain',
  trim: 'trimDb',
  eqLowMidGainDb: 'eqLowMidGainDb',
  eqMidHighGainDb: 'eqMidHighGainDb',
};

export class CaseMidiControllerBridge {
  private mappings: CaseMidiMappingEntry[] = DEFAULT_PORTASTUDIO_MIDI_MAPPINGS.map(cloneMapping);
  private profiles: CaseMidiDeviceProfile[] = [
    cloneProfile(DEFAULT_CLASSIC_DEVICE_PROFILE),
    cloneProfile(CASE_FUTURE_CONTROLLER_PROFILE),
  ];
  private activeProfileId: string = DEFAULT_CLASSIC_DEVICE_PROFILE.id;
  private activeProfileName: string = DEFAULT_CLASSIC_DEVICE_PROFILE.name;
  private matchedDeviceName: string | null = null;
  private learnTarget: CaseMidiControlTarget | null = null;
  private lastEventLabel: string | null = null;
  private inputs: CaseMidiDeviceSummary[] = [];
  private outputs: CaseMidiDeviceSummary[] = [];
  private inputPorts = new Map<string, CaseMidiInputPortLike>();
  private outputPorts = new Map<string, CaseMidiOutputPortLike>();
  private midiAccess: MIDIAccess | null = null;
  private midiConnectionEpoch = 0;
  private pendingWebMidiConnect: {
    epoch: number;
    promise: Promise<{ ok: boolean; error?: string }>;
  } | null = null;
  private actions: CaseMidiEngineActions;
  private readonly listeners = new Set<() => void>();

  // Multi-message & encoder tracking (zero DOM/UI dependency)
  private readonly msbCache = new Map<string, number>();
  private readonly lsbCache = new Map<string, number>();
  private readonly pickupArmed = new Set<string>();
  private readonly pickupWaiting = new Set<string>();
  private readonly lastHardwareCalibratedNorm = new Map<string, number>();
  private readonly lastBridgeAppliedNorm = new Map<string, number>();
  private readonly lastFeedbackSignature = new Map<string, string>();
  private readonly lastFeedbackTargetNorm = new Map<string, number>();
  private cachedTargetBoundsMap: Map<string, ListedAutomationTarget['meta']> | null = null;
  private readonly activeTouchTargets = new Set<string>();
  private readonly lastInboundContinuousAtMs = new Map<string, number>();

  private selectedInputId: string | 'all' | null = 'all';
  private selectedOutputId: string | 'all' | null = 'all';
  private preferredInputFingerprint: string | null = null;
  private preferredOutputFingerprint: string | null = null;
  private selectedChannelIndex = 0;
  private bankOffset = 0;
  private bankSize = 6;
  private feedbackEnabled = true;
  private defaultTakeoverMode: CaseMidiTakeoverMode = 'immediate';
  private autoMatchProfiles = true;
  private customMappingsModified = false;
  private isDispatchingFeedback = false;
  private motorizedFeedbackHoldoffMs = 150;
  private persistenceRevision = 0;
  private statusStructureRevision = 0;

  constructor(actions: CaseMidiEngineActions, initialConfig?: CaseMidiPersistedConfig | null) {
    this.actions = actions;
    if (initialConfig) {
      this.hydratePersistenceState(initialConfig);
    }
  }

  public getPersistenceRevision(): number {
    return this.persistenceRevision;
  }

  public getStatusStructureRevision(): number {
    return this.statusStructureRevision;
  }

  public setActions(actions: CaseMidiEngineActions): void {
    this.actions = actions;
    this.cachedTargetBoundsMap = null;
  }

  private clearFeedbackCaches(): void {
    this.lastFeedbackSignature.clear();
    this.lastFeedbackTargetNorm.clear();
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(options?: { persisted?: boolean; structural?: boolean }): void {
    if (options?.persisted) {
      this.persistenceRevision += 1;
      this.statusStructureRevision += 1;
    } else if (options?.structural) {
      this.statusStructureRevision += 1;
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  public setLearnTarget(target: CaseMidiControlTarget | null): void {
    this.learnTarget = target;
    this.notify({ structural: true });
  }

  public setFeedbackEnabled(enabled: boolean): void {
    this.feedbackEnabled = Boolean(enabled);
    this.clearFeedbackCaches();
    if (this.feedbackEnabled) {
      this.syncFeedbackToController(true);
    }
    this.notify({ persisted: true });
  }

  public setDefaultTakeoverMode(mode: CaseMidiTakeoverMode): void {
    if (this.defaultTakeoverMode === mode) return;
    this.defaultTakeoverMode = mode;
    this.pickupArmed.clear();
    this.pickupWaiting.clear();
    this.lastHardwareCalibratedNorm.clear();
    this.notify({ persisted: true });
  }

  public setAutoMatchProfiles(enabled: boolean): void {
    this.autoMatchProfiles = Boolean(enabled);
    this.notify({ persisted: true });
  }

  public setSelectedInputPort(portId: string | 'all' | null): void {
    this.selectedInputId = portId;
    if (portId && portId !== 'all') {
      const found = this.inputs.find((i) => i.id === portId);
      if (found?.fingerprint) {
        this.preferredInputFingerprint = found.fingerprint;
      }
    } else {
      this.preferredInputFingerprint = null;
    }
    this.rebindAttachedInputHandlers();
    this.notify({ persisted: true });
  }

  public setSelectedOutputPort(portId: string | 'all' | null): void {
    this.selectedOutputId = portId;
    if (portId && portId !== 'all') {
      const found = this.outputs.find((o) => o.id === portId);
      if (found?.fingerprint) {
        this.preferredOutputFingerprint = found.fingerprint;
      }
    } else {
      this.preferredOutputFingerprint = null;
    }
    this.clearFeedbackCaches();
    if (this.feedbackEnabled && portId !== null) {
      this.syncFeedbackToController(true);
    }
    this.notify({ persisted: true });
  }

  public setMotorizedFeedbackHoldoffMs(ms: number): void {
    this.motorizedFeedbackHoldoffMs = Math.max(0, Math.min(2000, Math.round(ms)));
  }

  public setTargetTouchState(target: CaseMidiControlTarget, touched: boolean): void {
    if (touched) {
      this.activeTouchTargets.add(target);
    } else {
      this.activeTouchTargets.delete(target);
    }
    this.actions.setAutomationTouch?.(target as AutomationTargetKey, touched);
  }

  public notifyMachineChanged(): void {
    const chCount = Math.max(1, this.actions.getChannelCount());
    this.selectedChannelIndex = Math.max(0, Math.min(chCount - 1, this.selectedChannelIndex));
    this.bankOffset = Math.max(0, Math.min(chCount - 1, this.bankOffset));
    this.learnTarget = null;
    this.pickupArmed.clear();
    this.pickupWaiting.clear();
    this.lastHardwareCalibratedNorm.clear();
    this.lastBridgeAppliedNorm.clear();
    this.msbCache.clear();
    this.lsbCache.clear();
    this.clearFeedbackCaches();
    this.cachedTargetBoundsMap = null;
    this.activeTouchTargets.clear();
    this.lastInboundContinuousAtMs.clear();
    this.actions.setChannelSelection?.(this.selectedChannelIndex, this.bankOffset);
    if (this.feedbackEnabled) {
      this.syncFeedbackToController(true);
    }
    this.notify({ structural: true });
  }

  public setSelectedChannel(index: number): void {
    const chCount = Math.max(1, this.actions.getChannelCount());
    const next = Math.max(0, Math.min(chCount - 1, Math.floor(index)));
    if (next === this.selectedChannelIndex) return;
    this.selectedChannelIndex = next;
    this.pickupArmed.clear();
    this.pickupWaiting.clear();
    this.lastHardwareCalibratedNorm.clear();
    this.lastBridgeAppliedNorm.clear();
    this.clearFeedbackCaches();
    this.lastInboundContinuousAtMs.clear();
    this.actions.setChannelSelection?.(this.selectedChannelIndex, this.bankOffset);
    if (this.feedbackEnabled) {
      this.syncFeedbackToController(true);
    }
    this.notify({ structural: true });
  }

  public setBankOffset(offset: number): void {
    const chCount = Math.max(1, this.actions.getChannelCount());
    const maxOffset = Math.max(0, chCount - 1);
    const next = Math.max(0, Math.min(maxOffset, Math.floor(offset)));
    if (next === this.bankOffset) return;
    this.bankOffset = next;
    this.pickupArmed.clear();
    this.pickupWaiting.clear();
    this.lastHardwareCalibratedNorm.clear();
    this.lastBridgeAppliedNorm.clear();
    this.clearFeedbackCaches();
    this.lastInboundContinuousAtMs.clear();
    this.actions.setChannelSelection?.(this.selectedChannelIndex, this.bankOffset);
    if (this.feedbackEnabled) {
      this.syncFeedbackToController(true);
    }
    this.notify({ structural: true });
  }

  public setBankSize(size: number): void {
    this.bankSize = Math.max(1, Math.min(16, Math.floor(size)));
    this.notify({ persisted: true });
  }

  public resetDefaultMappings(): void {
    this.customMappingsModified = false;
    this.activateProfile(DEFAULT_CLASSIC_DEVICE_PROFILE.id);
    this.learnTarget = null;
    this.pickupArmed.clear();
    this.pickupWaiting.clear();
    this.lsbCache.clear();
    this.msbCache.clear();
    this.notify({ persisted: true });
  }

  public upsertMapping(entry: CaseMidiMappingEntry): void {
    const cleanType: CaseMidiMessageType = entry.messageType ?? 'cc';
    const nextEntry = cloneMapping({ ...entry, messageType: cleanType });
    this.mappings = [
      ...this.mappings.filter((m) => m.id !== nextEntry.id && m.target !== nextEntry.target),
      nextEntry,
    ];
    this.customMappingsModified = true;
    this.pickupArmed.clear();
    this.pickupWaiting.delete(nextEntry.id);
    this.lsbCache.clear();
    this.msbCache.clear();
    this.lastFeedbackSignature.delete(nextEntry.id);
    this.lastFeedbackTargetNorm.delete(nextEntry.id);
    this.notify({ persisted: true });
  }

  public updateMappingCalibration(
    mappingId: string,
    calibrationPatch: Partial<CaseMidiCalibrationConfig>
  ): boolean {
    let found = false;
    this.mappings = this.mappings.map((m) => {
      if (m.id !== mappingId) return m;
      found = true;
      return {
        ...m,
        calibration: {
          ...(m.calibration ?? {}),
          ...calibrationPatch,
        },
      };
    });
    if (found) {
      this.customMappingsModified = true;
      this.pickupArmed.delete(mappingId);
      this.pickupWaiting.delete(mappingId);
      this.lastHardwareCalibratedNorm.delete(mappingId);
      this.lastFeedbackSignature.delete(mappingId);
      this.lastFeedbackTargetNorm.delete(mappingId);
      this.notify({ persisted: true });
    }
    return found;
  }

  public removeMapping(mappingId: string): boolean {
    const before = this.mappings.length;
    this.mappings = this.mappings.filter((m) => m.id !== mappingId);
    if (this.mappings.length !== before) {
      this.customMappingsModified = true;
      this.pickupArmed.delete(mappingId);
      this.pickupWaiting.delete(mappingId);
      this.lastFeedbackSignature.delete(mappingId);
      this.lastFeedbackTargetNorm.delete(mappingId);
      this.notify({ persisted: true });
      return true;
    }
    return false;
  }

  public registerDeviceProfile(profile: CaseMidiDeviceProfile): void {
    const cloned = cloneProfile(profile);
    this.profiles = [...this.profiles.filter((p) => p.id !== cloned.id), cloned];
    this.notify({ persisted: true });
  }

  public deleteDeviceProfile(profileId: string): boolean {
    if (
      profileId === DEFAULT_CLASSIC_DEVICE_PROFILE.id ||
      profileId === CASE_FUTURE_CONTROLLER_PROFILE.id
    ) {
      return false;
    }
    const before = this.profiles.length;
    this.profiles = this.profiles.filter((p) => p.id !== profileId);
    if (this.profiles.length === before) return false;
    if (this.activeProfileId === profileId) {
      this.activateProfile(DEFAULT_CLASSIC_DEVICE_PROFILE.id);
    } else {
      this.notify({ persisted: true });
    }
    return true;
  }

  public saveCurrentAsProfile(profileName: string, profileId?: string): CaseMidiDeviceProfile {
    const cleanName = profileName.trim() || 'Perfil MIDI Personalizado';
    const cleanId =
      profileId ||
      `custom-${cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')}-${Date.now().toString(36)}`;
    const profile: CaseMidiDeviceProfile = {
      id: cleanId,
      name: cleanName,
      bankSize: this.bankSize,
      supportsFeedback: this.feedbackEnabled,
      capabilities: {
        supports14BitCc: true,
        supportsRelativeEncoders: true,
        supportsPitchBend: true,
        supportsLedFeedback: this.feedbackEnabled,
      },
      mappings: this.mappings.map(cloneMapping),
    };
    this.registerDeviceProfile(profile);
    this.activeProfileId = profile.id;
    this.activeProfileName = profile.name;
    this.customMappingsModified = false;
    this.notify({ persisted: true });
    return profile;
  }

  public listDeviceProfiles(): readonly CaseMidiDeviceProfile[] {
    return this.profiles;
  }

  public activateProfile(profileId: string): boolean {
    const found = this.profiles.find((p) => p.id === profileId);
    if (!found) return false;
    this.activeProfileId = found.id;
    this.activeProfileName = found.name;
    this.mappings = found.mappings.map(cloneMapping);
    if (typeof found.bankSize === 'number' && Number.isFinite(found.bankSize)) {
      this.bankSize = Math.max(1, Math.min(16, Math.floor(found.bankSize)));
    }
    if (typeof found.supportsFeedback === 'boolean') {
      this.feedbackEnabled = found.supportsFeedback;
    }
    this.customMappingsModified = false;
    this.pickupArmed.clear();
    this.pickupWaiting.clear();
    this.lastHardwareCalibratedNorm.clear();
    this.lastBridgeAppliedNorm.clear();
    this.lsbCache.clear();
    this.msbCache.clear();
    this.clearFeedbackCaches();
    this.syncFeedbackToController(true);
    this.notify({ persisted: true });
    return true;
  }

  public matchConnectedDeviceProfile(
    devices: readonly CaseMidiDeviceSummary[] = [...this.inputs, ...this.outputs]
  ): CaseMidiDeviceProfile | null {
    for (const dev of devices) {
      if (dev.state === 'disconnected') continue;
      for (const prof of this.profiles) {
        if (prof.id === DEFAULT_CLASSIC_DEVICE_PROFILE.id) continue;
        if (prof.id === CASE_FUTURE_CONTROLLER_PROFILE.id) continue;
        const mOk =
          !prof.manufacturerPattern ||
          new RegExp(prof.manufacturerPattern, 'i').test(dev.manufacturer);
        const nOk =
          !prof.deviceNamePattern || new RegExp(prof.deviceNamePattern, 'i').test(dev.name);
        if (mOk && nOk && (prof.manufacturerPattern || prof.deviceNamePattern)) {
          this.matchedDeviceName = dev.name;
          this.activateProfile(prof.id);
          return prof;
        }
      }
    }
    return null;
  }

  public exportProfile(profileName = this.activeProfileName): CaseMidiDeviceProfile {
    return {
      id: this.activeProfileId,
      name: profileName,
      bankSize: this.bankSize,
      supportsFeedback: this.feedbackEnabled,
      mappings: this.mappings.map(cloneMapping),
    };
  }

  public importProfile(profile: CaseMidiDeviceProfile, activate = true): void {
    this.registerDeviceProfile(profile);
    if (activate) {
      this.activateProfile(profile.id);
    }
  }

  public exportPersistenceState(): CaseMidiPersistedConfig {
    return {
      version: 1,
      activeProfileId: this.activeProfileId,
      profiles: this.profiles.map(cloneProfile),
      mappings: this.mappings.map(cloneMapping),
      selectedInputId: this.selectedInputId,
      selectedOutputId: this.selectedOutputId,
      preferredInputFingerprint: this.preferredInputFingerprint,
      preferredOutputFingerprint: this.preferredOutputFingerprint,
      feedbackEnabled: this.feedbackEnabled,
      defaultTakeoverMode: this.defaultTakeoverMode,
      bankSize: this.bankSize,
      autoMatchProfiles: this.autoMatchProfiles,
      customMappingsModified: this.customMappingsModified,
    };
  }

  public importExternalConfig(config: CaseMidiPersistedConfig): boolean {
    const ok = this.hydratePersistenceState(config, {
      mergeExistingProfiles: true,
      preserveLocalPortsIfMissing: true,
    });
    if (ok && this.feedbackEnabled) {
      this.syncFeedbackToController(true);
    }
    return ok;
  }

  public hydratePersistenceState(
    raw: unknown,
    options?: {
      mergeExistingProfiles?: boolean;
      preserveLocalPortsIfMissing?: boolean;
    }
  ): boolean {
    if (!raw || typeof raw !== 'object') return false;
    const src = raw as Partial<CaseMidiPersistedConfig>;

    const baseProfiles = [
      cloneProfile(DEFAULT_CLASSIC_DEVICE_PROFILE),
      cloneProfile(CASE_FUTURE_CONTROLLER_PROFILE),
    ];
    if (Array.isArray(src.profiles)) {
      const merged = new Map<string, CaseMidiDeviceProfile>();
      for (const bp of baseProfiles) merged.set(bp.id, bp);
      if (options?.mergeExistingProfiles) {
        for (const existing of this.profiles) {
          merged.set(existing.id, cloneProfile(existing));
        }
      }
      for (const p of src.profiles) {
        if (p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.mappings)) {
          merged.set(p.id, cloneProfile(p));
        }
      }
      this.profiles = Array.from(merged.values());
    } else if (!options?.mergeExistingProfiles) {
      this.profiles = baseProfiles;
    }

    if (typeof src.activeProfileId === 'string') {
      const found = this.profiles.find((p) => p.id === src.activeProfileId);
      if (found) {
        this.activeProfileId = found.id;
        this.activeProfileName = found.name;
      }
    }

    if (Array.isArray(src.mappings)) {
      this.mappings = src.mappings
        .filter((m) => m && typeof m.id === 'string' && typeof m.target === 'string')
        .map(cloneMapping);
    }

    const preserveMissingPorts = Boolean(options?.preserveLocalPortsIfMissing);
    const shouldApplyInputPort = (candidate: unknown): boolean => {
      if (candidate !== null && candidate !== 'all' && typeof candidate !== 'string') return false;
      if (!preserveMissingPorts || candidate === 'all' || candidate === null) return true;
      return this.inputs.some(
        (i) => i.id === candidate || (src.preferredInputFingerprint && i.fingerprint === src.preferredInputFingerprint)
      );
    };
    const shouldApplyOutputPort = (candidate: unknown): boolean => {
      if (candidate !== null && candidate !== 'all' && typeof candidate !== 'string') return false;
      if (!preserveMissingPorts || candidate === 'all' || candidate === null) return true;
      return this.outputs.some(
        (o) => o.id === candidate || (src.preferredOutputFingerprint && o.fingerprint === src.preferredOutputFingerprint)
      );
    };

    if (shouldApplyInputPort(src.selectedInputId)) {
      this.selectedInputId = src.selectedInputId ?? 'all';
      this.preferredInputFingerprint =
        typeof src.preferredInputFingerprint === 'string' ? src.preferredInputFingerprint : null;
    }
    if (shouldApplyOutputPort(src.selectedOutputId)) {
      this.selectedOutputId = src.selectedOutputId ?? 'all';
      this.preferredOutputFingerprint =
        typeof src.preferredOutputFingerprint === 'string' ? src.preferredOutputFingerprint : null;
    }

    if (typeof src.feedbackEnabled === 'boolean') {
      this.feedbackEnabled = src.feedbackEnabled;
    }
    if (src.defaultTakeoverMode === 'pickup' || src.defaultTakeoverMode === 'immediate') {
      this.defaultTakeoverMode = src.defaultTakeoverMode;
    }
    if (typeof src.bankSize === 'number' && Number.isFinite(src.bankSize)) {
      this.bankSize = Math.max(1, Math.min(16, Math.floor(src.bankSize)));
    }
    if (typeof src.autoMatchProfiles === 'boolean') {
      this.autoMatchProfiles = src.autoMatchProfiles;
    }
    if (typeof src.customMappingsModified === 'boolean') {
      this.customMappingsModified = src.customMappingsModified;
    }

    this.pickupArmed.clear();
    this.pickupWaiting.clear();
    this.lastHardwareCalibratedNorm.clear();
    this.lastBridgeAppliedNorm.clear();
    this.clearFeedbackCaches();
    this.activeTouchTargets.clear();
    this.lastInboundContinuousAtMs.clear();
    this.rebindAttachedInputHandlers();
    this.notify({ persisted: true });
    return true;
  }

  public listModelAutomatableTargets(): ListedAutomationTarget[] {
    return this.actions.listAutomatableTargets?.() ?? [];
  }

  private getSupportedAutomationTargetMap(): Map<string, ListedAutomationTarget> | null {
    const list = this.actions.listAutomatableTargets?.();
    if (!list) return null;
    const map = new Map<string, ListedAutomationTarget>();
    const bounds = new Map<string, ListedAutomationTarget['meta']>();
    for (const item of list) {
      map.set(item.target, item);
      bounds.set(item.target, item.meta);
    }
    this.cachedTargetBoundsMap = bounds;
    return map;
  }

  private describeTargetBounds(
    targetKey: AutomationTargetKey,
    cachedSupportedMap?: Map<string, ListedAutomationTarget> | null
  ): {
    label: string;
    min: number;
    max: number;
    defaultValue: number;
    unit: string;
    stepCurve?: boolean;
    interpolation?: 'linear' | 'logarithmic' | 'step';
    valueLabels?: readonly string[];
  } {
    const fromHardware = this.actions.getHardwareParameterDescriptor?.(targetKey);
    if (fromHardware) return fromHardware;
    const fromArgMap = cachedSupportedMap?.get(targetKey);
    if (fromArgMap) return fromArgMap.meta;
    const fromCachedBounds = this.cachedTargetBoundsMap?.get(targetKey);
    if (fromCachedBounds) return fromCachedBounds;
    if (cachedSupportedMap === undefined) {
      const fromEngineList = this.getSupportedAutomationTargetMap()?.get(targetKey);
      if (fromEngineList) return fromEngineList.meta;
    }
    return describeAutomationTarget(targetKey);
  }

  public isAutomationAvailable(): boolean {
    return Boolean(
      this.actions.toggleAutomationEnabled ||
        this.actions.cycleAutomationMode ||
        this.actions.setAutomationMode
    );
  }

  public isTargetSupported(
    target: CaseMidiControlTarget,
    cachedSupportedMap?: Map<string, ListedAutomationTarget> | null
  ): boolean {
    if (
      target === 'transport:play' ||
      target === 'transport:stop' ||
      target === 'transport:pause' ||
      target === 'transport:rewind' ||
      target === 'transport:fast-forward' ||
      target === 'transport:zero-return' ||
      target === 'transport:record' ||
      target === 'transport:punch' ||
      target === 'channel:select-prev' ||
      target === 'channel:select-next' ||
      target === 'bank:prev' ||
      target === 'bank:next'
    ) {
      return true;
    }
    if (target.startsWith('automation:')) {
      return this.isAutomationAvailable();
    }
    if (target.startsWith('channel:select:')) {
      const ch = Number(target.slice('channel:select:'.length));
      return Number.isInteger(ch) && ch >= 1 && ch <= this.actions.getChannelCount();
    }

    // Virtual strip targets resolve to concrete channels on the active machine
    if (target.startsWith('selected-ch:') || target.startsWith('bank-ch:')) {
      const resolved = this.resolveChannelTarget(target);
      if (!resolved) return false;
      const concrete: CaseMidiControlTarget = `ch:${resolved.channelIndex + 1}:${resolved.param}`;
      return this.isTargetSupported(concrete, cachedSupportedMap);
    }

    // Fast O(1) validation without building a 150-entry descriptor Map on every inbound CC tick
    const fastCheck =
      cachedSupportedMap === undefined ? this.actions.isAutomationTargetSupported : undefined;
    if (fastCheck) {
      if (target.startsWith('param:')) {
        return fastCheck(target.slice('param:'.length) as AutomationTargetKey);
      }
      if (target === 'master:fader') return fastCheck('master:fader');
      if (target === 'auxReturn:gain') return fastCheck('auxReturn:gain');
      if (target === 'phones:level') return fastCheck('master:phonesLevel');
      if (target.startsWith('ch:')) {
        const resolved = this.resolveChannelTarget(target);
        if (!resolved) return false;
        if (resolved.param === 'recArmed') {
          if (this.actions.isChannelRecArmSupported) {
            return this.actions.isChannelRecArmSupported(resolved.channelIndex);
          }
          const trackCount = this.actions.getTrackChannelCount?.() ?? this.actions.getChannelCount();
          return resolved.channelIndex < trackCount;
        }
        const autoParam = CHANNEL_CONTROL_TO_AUTOMATION_PARAM[resolved.param];
        if (!autoParam) return false;
        return fastCheck(`ch:${resolved.channelIndex + 1}:${autoParam}` as AutomationTargetKey);
      }
      return false;
    }

    if (cachedSupportedMap === undefined && this.cachedTargetBoundsMap) {
      const cachedBounds = this.cachedTargetBoundsMap;
      if (target.startsWith('param:')) {
        return cachedBounds.has(target.slice('param:'.length));
      }
      if (target === 'master:fader') return cachedBounds.has('master:fader');
      if (target === 'auxReturn:gain') return cachedBounds.has('auxReturn:gain');
      if (target === 'phones:level') return cachedBounds.has('master:phonesLevel');
      if (target.startsWith('ch:')) {
        const resolved = this.resolveChannelTarget(target);
        if (!resolved) return false;
        if (resolved.param === 'recArmed') {
          if (this.actions.isChannelRecArmSupported) {
            return this.actions.isChannelRecArmSupported(resolved.channelIndex);
          }
          const trackCount = this.actions.getTrackChannelCount?.() ?? this.actions.getChannelCount();
          return resolved.channelIndex < trackCount;
        }
        const autoParam = CHANNEL_CONTROL_TO_AUTOMATION_PARAM[resolved.param];
        if (!autoParam) return false;
        return cachedBounds.has(`ch:${resolved.channelIndex + 1}:${autoParam}`);
      }
      return false;
    }

    const supportedMap =
      cachedSupportedMap !== undefined ? cachedSupportedMap : this.getSupportedAutomationTargetMap();

    if (target.startsWith('param:')) {
      const rawKey = target.slice('param:'.length);
      if (!supportedMap) return true;
      return supportedMap.has(rawKey);
    }

    if (!supportedMap) {
      if (target.startsWith('ch:')) {
        return this.resolveChannelTarget(target) !== null;
      }
      return target === 'master:fader' || target === 'auxReturn:gain' || target === 'phones:level';
    }

    if (target === 'master:fader') return supportedMap.has('master:fader');
    if (target === 'auxReturn:gain') return supportedMap.has('auxReturn:gain');
    if (target === 'phones:level') return supportedMap.has('master:phonesLevel');

    if (target.startsWith('ch:')) {
      const resolved = this.resolveChannelTarget(target);
      if (!resolved) return false;
      if (resolved.param === 'recArmed') {
        if (this.actions.isChannelRecArmSupported) {
          return this.actions.isChannelRecArmSupported(resolved.channelIndex);
        }
        const trackCount = this.actions.getTrackChannelCount?.() ?? this.actions.getChannelCount();
        return resolved.channelIndex < trackCount;
      }
      const autoParam = CHANNEL_CONTROL_TO_AUTOMATION_PARAM[resolved.param];
      if (!autoParam) return false;
      return supportedMap.has(`ch:${resolved.channelIndex + 1}:${autoParam}`);
    }

    return false;
  }

  /**
   * Lists ONLY the real parameters exposed by the active Portastudio machine model.
   * Never exposes phantom controls that do not exist on the emulated hardware.
   */
  public listAssignableTargets(): CaseMidiAssignableTargetDescriptor[] {
    const out: CaseMidiAssignableTargetDescriptor[] = [];
    const chCount = Math.max(1, this.actions.getChannelCount());
    const supportedMap = this.getSupportedAutomationTargetMap();

    // 1. Transport (always present on Portastudio decks)
    const transportItems: Array<{ target: CaseMidiControlTarget; label: string }> = [
      { target: 'transport:play', label: 'Transporte · PLAY' },
      { target: 'transport:stop', label: 'Transporte · STOP' },
      { target: 'transport:pause', label: 'Transporte · PAUSE' },
      { target: 'transport:rewind', label: 'Transporte · REW' },
      { target: 'transport:fast-forward', label: 'Transporte · FF' },
      { target: 'transport:zero-return', label: 'Transporte · ZERO RETURN' },
      { target: 'transport:record', label: 'Transporte · REC' },
      { target: 'transport:punch', label: 'Transporte · Punch In/Out (Pedal)' },
    ];
    for (const item of transportItems) {
      out.push({
        target: item.target,
        label: item.label,
        group: 'transport',
        groupLabel: 'Transporte',
        min: 0,
        max: 1,
        defaultValue: 0,
        unit: '',
        valueType: 'trigger',
      });
    }

    // 2. Machine-accurate parameters
    if (supportedMap) {
      const seenTargets = new Set<string>();
      const pushChannelRecArmIfSupported = (chIdx: number) => {
        const key: CaseMidiControlTarget = `ch:${chIdx + 1}:recArmed`;
        if (seenTargets.has(key)) return;
        if (this.isTargetSupported(key, supportedMap)) {
          seenTargets.add(key);
          out.push({
            target: key,
            label: `CH ${chIdx + 1} · REC Arm`,
            group: 'channel',
            groupLabel: `Canal ${chIdx + 1}`,
            min: 0,
            max: 1,
            defaultValue: 0,
            unit: '',
            valueType: 'toggle',
            valueLabels: ['SAFE', 'REC'],
          });
        }
      };

      const chRecInserted = new Set<number>();
      for (const item of supportedMap.values()) {
        const key = item.target;
        const meta = item.meta;
        const group = meta.group ?? 'master';
        const groupLabel = meta.groupLabel ?? 'Parámetros de Máquina';
        const valueType: CaseMidiAssignableTargetDescriptor['valueType'] = meta.stepCurve
          ? meta.max - meta.min <= 1.001
            ? 'toggle'
            : 'step'
          : 'continuous';

        let canonicalTarget: CaseMidiControlTarget = `param:${key}`;
        if (key === 'master:fader') canonicalTarget = 'master:fader';
        else if (key === 'auxReturn:gain') canonicalTarget = 'auxReturn:gain';
        else if (key === 'master:phonesLevel') canonicalTarget = 'phones:level';
        else if (key.startsWith('ch:')) {
          const parts = key.split(':');
          const chNum = Number(parts[1]);
          const p = parts[2];
          if (p === 'fader') canonicalTarget = `ch:${chNum}:fader`;
          else if (p === 'pan') canonicalTarget = `ch:${chNum}:pan`;
          else if (p === 'mute') canonicalTarget = `ch:${chNum}:mute`;
          else if (p === 'solo') canonicalTarget = `ch:${chNum}:solo`;
          else if (p === 'auxGain') canonicalTarget = `ch:${chNum}:auxGain`;
          else if (p === 'aux2Gain') canonicalTarget = `ch:${chNum}:aux2Gain`;
          else if (p === 'trimDb') canonicalTarget = `ch:${chNum}:trim`;
          else if (p === 'eqLowMidGainDb') canonicalTarget = `ch:${chNum}:eqLowMidGainDb`;
          else if (p === 'eqMidHighGainDb') canonicalTarget = `ch:${chNum}:eqMidHighGainDb`;
        }

        if (!seenTargets.has(canonicalTarget)) {
          seenTargets.add(canonicalTarget);
          out.push({
            target: canonicalTarget,
            label: meta.label,
            group,
            groupLabel,
            min: meta.min,
            max: meta.max,
            defaultValue: meta.defaultValue,
            unit: meta.unit,
            valueType,
            valueLabels: meta.valueLabels,
            interpolation: meta.interpolation,
          });
        }

        if (key.startsWith('ch:')) {
          const chNum = Number(key.split(':')[1]);
          if (Number.isInteger(chNum) && chNum >= 1 && !chRecInserted.has(chNum)) {
            chRecInserted.add(chNum);
            pushChannelRecArmIfSupported(chNum - 1);
          }
        }
      }
    } else {
      // Fallback when connected to standalone actions without automation catalog
      for (let i = 0; i < chCount; i++) {
        const ch = i + 1;
        const chGroupLabel = `Canal ${ch}`;
        const basic: Array<{
          target: CaseMidiControlTarget;
          label: string;
          min: number;
          max: number;
          defaultValue: number;
          unit: string;
          valueType: CaseMidiAssignableTargetDescriptor['valueType'];
        }> = [
          { target: `ch:${ch}:fader`, label: `CH ${ch} · Fader`, min: 0, max: 1, defaultValue: 0, unit: '', valueType: 'continuous' },
          { target: `ch:${ch}:pan`, label: `CH ${ch} · Pan`, min: -1, max: 1, defaultValue: 0, unit: '', valueType: 'continuous' },
          { target: `ch:${ch}:trim`, label: `CH ${ch} · Trim`, min: 0, max: 50, defaultValue: 0, unit: 'dB', valueType: 'continuous' },
          { target: `ch:${ch}:eqLowMidGainDb`, label: `CH ${ch} · EQ Low`, min: -15, max: 15, defaultValue: 0, unit: 'dB', valueType: 'continuous' },
          { target: `ch:${ch}:eqMidHighGainDb`, label: `CH ${ch} · EQ High`, min: -15, max: 15, defaultValue: 0, unit: 'dB', valueType: 'continuous' },
          { target: `ch:${ch}:auxGain`, label: `CH ${ch} · AUX 1`, min: 0, max: 1, defaultValue: 0, unit: '', valueType: 'continuous' },
          { target: `ch:${ch}:mute`, label: `CH ${ch} · Mute`, min: 0, max: 1, defaultValue: 0, unit: '', valueType: 'toggle' },
          { target: `ch:${ch}:solo`, label: `CH ${ch} · Solo`, min: 0, max: 1, defaultValue: 0, unit: '', valueType: 'toggle' },
          { target: `ch:${ch}:recArmed`, label: `CH ${ch} · REC Arm`, min: 0, max: 1, defaultValue: 0, unit: '', valueType: 'toggle' },
        ];
        for (const b of basic) {
          out.push({ ...b, group: 'channel', groupLabel: chGroupLabel });
        }
      }
      out.push(
        { target: 'auxReturn:gain', label: 'AUX Return Gain', group: 'return', groupLabel: 'Retornos', min: 0, max: 1, defaultValue: 0, unit: '', valueType: 'continuous' },
        { target: 'master:fader', label: 'Master Fader', group: 'master', groupLabel: 'Master', min: 0, max: 1, defaultValue: 0.7, unit: '', valueType: 'continuous' },
        { target: 'phones:level', label: 'Phones Level', group: 'master', groupLabel: 'Master', min: 0, max: 1, defaultValue: 0.7, unit: '', valueType: 'continuous' }
      );
    }

    // 3. Automation modes (only if available via interface)
    if (this.isAutomationAvailable()) {
      const autoItems: Array<{ target: CaseMidiControlTarget; label: string; valueType: 'toggle' | 'trigger' }> = [
        { target: 'automation:toggle-enabled', label: 'Automatización · ON/OFF', valueType: 'toggle' },
        { target: 'automation:cycle-mode', label: 'Automatización · Siguiente Modo', valueType: 'trigger' },
        { target: 'automation:mode:off', label: 'Automatización · Modo OFF', valueType: 'trigger' },
        { target: 'automation:mode:read', label: 'Automatización · Modo READ', valueType: 'trigger' },
        { target: 'automation:mode:write', label: 'Automatización · Modo WRITE', valueType: 'trigger' },
        { target: 'automation:mode:touch', label: 'Automatización · Modo TOUCH', valueType: 'trigger' },
        { target: 'automation:mode:latch', label: 'Automatización · Modo LATCH', valueType: 'trigger' },
      ];
      for (const a of autoItems) {
        out.push({
          target: a.target,
          label: a.label,
          group: 'automation',
          groupLabel: 'Automatización',
          min: 0,
          max: 1,
          defaultValue: 0,
          unit: '',
          valueType: a.valueType,
        });
      }
    }

    // 4. Controller Bank / Strip Navigation
    const navItems: Array<{ target: CaseMidiControlTarget; label: string }> = [
      { target: 'channel:select-prev', label: 'Canal Seleccionado · Anterior' },
      { target: 'channel:select-next', label: 'Canal Seleccionado · Siguiente' },
      { target: 'bank:prev', label: 'Banco de Canales · Anterior' },
      { target: 'bank:next', label: 'Banco de Canales · Siguiente' },
    ];
    for (let i = 1; i <= chCount; i++) {
      navItems.push({ target: `channel:select:${i}`, label: `Seleccionar Canal ${i}` });
    }
    for (const n of navItems) {
      out.push({
        target: n.target,
        label: n.label,
        group: 'navigation',
        groupLabel: 'Controlador · Navegación / Banco',
        min: 0,
        max: 1,
        defaultValue: 0,
        unit: '',
        valueType: 'trigger',
      });
    }

    return out;
  }

  public getStatus(): CaseMidiControllerStatus {
    const supported =
      typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
    const hasConnectedPort =
      this.inputs.some((i) => i.state === 'connected') ||
      this.outputs.some((o) => o.state === 'connected');
    return {
      supported,
      active: Boolean(this.midiAccess) || hasConnectedPort,
      profileName: this.activeProfileName,
      activeProfileId: this.activeProfileId,
      profiles: this.profiles,
      inputs: this.inputs,
      outputs: this.outputs,
      selectedInputId: this.selectedInputId,
      selectedOutputId: this.selectedOutputId,
      preferredInputFingerprint: this.preferredInputFingerprint,
      preferredOutputFingerprint: this.preferredOutputFingerprint,
      matchedDeviceName: this.matchedDeviceName,
      feedbackEnabled: this.feedbackEnabled,
      defaultTakeoverMode: this.defaultTakeoverMode,
      autoMatchProfiles: this.autoMatchProfiles,
      selectedChannelIndex: this.selectedChannelIndex,
      bankOffset: this.bankOffset,
      bankSize: this.bankSize,
      learnTarget: this.learnTarget,
      lastEventLabel: this.lastEventLabel,
      pickupWaitingMappingIds: Array.from(this.pickupWaiting),
      mappings: this.mappings,
      sysexEnabled: false,
    };
  }

  private rebindAttachedInputHandlers(): void {
    for (const [id, port] of this.inputPorts.entries()) {
      const isConnected = port.state !== 'disconnected';
      const isSelected =
        this.selectedInputId === 'all' ||
        (this.selectedInputId !== null && id === this.selectedInputId);
      if (isConnected && isSelected) {
        const name = port.name || 'Dispositivo MIDI';
        port.onmidimessage = (ev) => {
          if (ev.data) {
            this.handleMidiMessage(ev.data, name);
          }
        };
      } else {
        port.onmidimessage = null;
      }
    }
  }

  /**
   * Headless / testable attachment for virtual or native MIDI ports without requiring browser Web MIDI UI.
   */
  public attachExternalPorts(
    inputs: readonly CaseMidiInputPortLike[],
    outputs: readonly CaseMidiOutputPortLike[] = []
  ): void {
    // Detach old handlers cleanly
    for (const oldPort of this.inputPorts.values()) {
      oldPort.onmidimessage = null;
    }
    this.inputPorts.clear();

    const inSummaries: CaseMidiDeviceSummary[] = [];
    for (const input of inputs) {
      const name = input.name || 'Dispositivo MIDI';
      const manufacturer = input.manufacturer || 'Genérico';
      const state = input.state === 'disconnected' ? 'disconnected' : 'connected';
      const fingerprint = buildMidiDeviceFingerprint(manufacturer, name);
      inSummaries.push({
        id: input.id,
        name,
        manufacturer,
        state,
        type: 'input',
        version: input.version ?? undefined,
        fingerprint,
      });
      this.inputPorts.set(input.id, input);
    }

    // Reconcile selected input port on reconnect
    if (this.selectedInputId && this.selectedInputId !== 'all') {
      const exactConnected = inSummaries.find(
        (i) => i.id === this.selectedInputId && i.state === 'connected'
      );
      if (!exactConnected && this.preferredInputFingerprint) {
        const byFingerprint = inSummaries.find(
          (i) => i.fingerprint === this.preferredInputFingerprint && i.state === 'connected'
        );
        if (byFingerprint) {
          this.selectedInputId = byFingerprint.id;
        }
      }
    }

    this.outputPorts.clear();
    const outSummaries: CaseMidiDeviceSummary[] = [];
    for (const output of outputs) {
      const name = output.name || 'Salida MIDI';
      const manufacturer = output.manufacturer || 'Genérico';
      const state = output.state === 'disconnected' ? 'disconnected' : 'connected';
      const fingerprint = buildMidiDeviceFingerprint(manufacturer, name);
      outSummaries.push({
        id: output.id,
        name,
        manufacturer,
        state,
        type: 'output',
        version: output.version ?? undefined,
        fingerprint,
      });
      this.outputPorts.set(output.id, output);
    }

    // Reconcile selected output port on reconnect
    if (this.selectedOutputId && this.selectedOutputId !== 'all') {
      const exactConnected = outSummaries.find(
        (o) => o.id === this.selectedOutputId && o.state === 'connected'
      );
      if (!exactConnected && this.preferredOutputFingerprint) {
        const byFingerprint = outSummaries.find(
          (o) => o.fingerprint === this.preferredOutputFingerprint && o.state === 'connected'
        );
        if (byFingerprint) {
          this.selectedOutputId = byFingerprint.id;
        }
      }
    }

    this.inputs = inSummaries;
    this.outputs = outSummaries;
    this.rebindAttachedInputHandlers();
    this.clearFeedbackCaches();

    if (
      this.autoMatchProfiles &&
      !this.customMappingsModified &&
      this.activeProfileId === DEFAULT_CLASSIC_DEVICE_PROFILE.id
    ) {
      this.matchConnectedDeviceProfile([...inSummaries, ...outSummaries]);
    }

    const connectedOutputs = outSummaries.filter((o) => o.state === 'connected');
    if (this.feedbackEnabled && connectedOutputs.length > 0 && this.selectedOutputId !== null) {
      this.syncFeedbackToController(true);
    }

    this.notify({ structural: true });
  }

  public async ensureWebMidiConnected(): Promise<{ ok: boolean; error?: string }> {
    if (this.midiAccess) {
      return { ok: true };
    }
    if (
      this.pendingWebMidiConnect &&
      this.pendingWebMidiConnect.epoch === this.midiConnectionEpoch
    ) {
      return this.pendingWebMidiConnect.promise;
    }
    return this.connectWebMidi();
  }

  public async connectWebMidi(): Promise<{ ok: boolean; error?: string }> {
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      return { ok: false, error: 'Web MIDI no está disponible en este navegador/entorno.' };
    }
    if (
      this.pendingWebMidiConnect &&
      this.pendingWebMidiConnect.epoch === this.midiConnectionEpoch
    ) {
      return this.pendingWebMidiConnect.promise;
    }

    const reqEpoch = this.midiConnectionEpoch;
    let connectPromise: Promise<{ ok: boolean; error?: string }> | null = null;
    connectPromise = (async (): Promise<{ ok: boolean; error?: string }> => {
      try {
        if (this.midiAccess) {
          this.midiAccess.onstatechange = null;
          for (const input of this.midiAccess.inputs.values()) {
            input.onmidimessage = null;
          }
        }
        const access = await navigator.requestMIDIAccess({ sysex: false });
        if (reqEpoch !== this.midiConnectionEpoch) {
          access.onstatechange = null;
          for (const input of access.inputs.values()) {
            input.onmidimessage = null;
          }
          return { ok: false, error: 'Conexión Web MIDI cancelada.' };
        }
        this.midiAccess = access;
        this.bindAccessPorts(access);
        access.onstatechange = () => {
          if (this.midiAccess === access) {
            this.bindAccessPorts(access);
          }
        };
        this.notify({ structural: true });
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'No se pudo autorizar acceso Web MIDI.',
        };
      } finally {
        if (this.pendingWebMidiConnect?.promise === connectPromise) {
          this.pendingWebMidiConnect = null;
        }
      }
    })();

    this.pendingWebMidiConnect = { epoch: reqEpoch, promise: connectPromise };
    return connectPromise;
  }

  private bindAccessPorts(access: MIDIAccess): void {
    const inputs = Array.from(access.inputs.values()) as unknown as CaseMidiInputPortLike[];
    const outputs = access.outputs
      ? (Array.from(access.outputs.values()) as unknown as CaseMidiOutputPortLike[])
      : [];
    this.attachExternalPorts(inputs, outputs);
  }

  public disconnectWebMidi(): void {
    this.midiConnectionEpoch += 1;
    this.pendingWebMidiConnect = null;
    this.learnTarget = null;
    if (this.midiAccess) {
      this.midiAccess.onstatechange = null;
      for (const input of this.midiAccess.inputs.values()) {
        input.onmidimessage = null;
      }
      this.midiAccess = null;
    }
    for (const port of this.inputPorts.values()) {
      port.onmidimessage = null;
    }
    this.inputPorts.clear();
    this.inputs = [];
    this.outputs = [];
    this.outputPorts.clear();
    this.matchedDeviceName = null;
    this.clearFeedbackCaches();
    this.notify({ structural: true });
  }

  /**
   * Resolves virtual strip targets (`selected-ch:*`, `bank-ch:*`) to concrete channel indices,
   * and returns the current normalized [0..1] value from the audio engine / actions.
   */
  public resolveTargetCurrentNormalized(
    target: CaseMidiControlTarget,
    cachedSupportedMap?: Map<string, ListedAutomationTarget> | null
  ): number | null {
    const supportedMap =
      cachedSupportedMap !== undefined ? cachedSupportedMap : this.getSupportedAutomationTargetMap();

    if (target === 'master:fader') {
      if (!this.isTargetSupported(target, supportedMap)) return null;
      return this.actions.getParameterValue ? clamp01(this.actions.getParameterValue('master:fader')) : null;
    }
    if (target === 'auxReturn:gain') {
      if (!this.isTargetSupported(target, supportedMap)) return null;
      return this.actions.getParameterValue ? clamp01(this.actions.getParameterValue('auxReturn:gain')) : null;
    }
    if (target === 'phones:level') {
      if (!this.isTargetSupported(target, supportedMap)) return null;
      return this.actions.getParameterValue ? clamp01(this.actions.getParameterValue('master:phonesLevel')) : null;
    }
    if (target.startsWith('param:')) {
      const modelTarget = target.slice('param:'.length) as AutomationTargetKey;
      if (!this.isTargetSupported(target, supportedMap)) return null;
      const meta = this.describeTargetBounds(modelTarget, supportedMap);
      const val = this.actions.getParameterValue?.(modelTarget);
      if (val === undefined || !Number.isFinite(val)) return null;
      if (meta.interpolation === 'logarithmic' && meta.min > 0 && meta.max > meta.min) {
        const clamped = Math.max(meta.min, Math.min(meta.max, val));
        return clamp01(Math.log(clamped / meta.min) / Math.log(meta.max / meta.min));
      }
      const span = Math.max(1e-6, meta.max - meta.min);
      return clamp01((val - meta.min) / span);
    }

    const resolved = this.resolveChannelTarget(target);
    if (resolved) {
      if (!this.isTargetSupported(target, supportedMap)) return null;
      const chNum = resolved.channelIndex + 1;
      const ch = this.actions.getChannelState(resolved.channelIndex);
      if (!ch) return null;
      switch (resolved.param) {
        case 'fader':
          return clamp01(ch.fader);
        case 'pan':
          return clamp01((ch.pan + 1) * 0.5);
        case 'mute':
          return ch.mute ? 1 : 0;
        case 'solo':
          return ch.solo ? 1 : 0;
        case 'auxGain':
          return clamp01(ch.auxGain);
        case 'aux2Gain':
          return clamp01(ch.aux2Gain ?? 0);
        case 'trim': {
          const meta = this.describeTargetBounds(`ch:${chNum}:trimDb`, supportedMap);
          const span = Math.max(1e-6, meta.max - meta.min);
          return clamp01((ch.trimDb - meta.min) / span);
        }
        case 'eqLowMidGainDb': {
          const meta = this.describeTargetBounds(`ch:${chNum}:eqLowMidGainDb`, supportedMap);
          const span = Math.max(1e-6, meta.max - meta.min);
          return clamp01((ch.eqLowMidGainDb - meta.min) / span);
        }
        case 'eqMidHighGainDb': {
          const meta = this.describeTargetBounds(`ch:${chNum}:eqMidHighGainDb`, supportedMap);
          const span = Math.max(1e-6, meta.max - meta.min);
          return clamp01((ch.eqMidHighGainDb - meta.min) / span);
        }
        case 'recArmed':
          return ch.recArmed ? 1 : 0;
      }
    }

    const autoSnap = this.actions.getAutomationStateSnapshot?.();
    if (autoSnap) {
      if (target === 'automation:toggle-enabled') return autoSnap.enabled ? 1 : 0;
      if (target.startsWith('automation:mode:')) {
        const mode = target.slice('automation:mode:'.length) as AutomationMode;
        return autoSnap.globalMode === mode ? 1 : 0;
      }
    }

    const trSnap = this.actions.getTransportStateSnapshot?.();
    if (trSnap) {
      if (target === 'transport:play') return trSnap.state === 'PLAY' ? 1 : 0;
      if (target === 'transport:stop') return trSnap.state === 'STOP' ? 1 : 0;
      if (target === 'transport:pause') return trSnap.state === 'PAUSE' ? 1 : 0;
      if (target === 'transport:rewind') return trSnap.state === 'REW' ? 1 : 0;
      if (target === 'transport:fast-forward') return trSnap.state === 'FF' ? 1 : 0;
      if (target === 'transport:record') return trSnap.state === 'RECORD' ? 1 : 0;
      if (target === 'transport:punch') return trSnap.punchActive ? 1 : 0;
    }

    if (target.startsWith('channel:select:')) {
      const chOne = Number(target.slice('channel:select:'.length));
      if (Number.isInteger(chOne)) {
        return chOne - 1 === this.selectedChannelIndex ? 1 : 0;
      }
    }

    return null;
  }

  public getFeedbackStateSnapshot(): CaseMidiFeedbackStateSnapshot {
    const supportedMap = this.getSupportedAutomationTargetMap();
    const valuesByTarget: Record<string, number> = {};
    for (const mapping of this.mappings) {
      const v = this.resolveTargetCurrentNormalized(mapping.target, supportedMap);
      if (v !== null) {
        valuesByTarget[mapping.target] = v;
      }
    }
    const auto = this.actions.getAutomationStateSnapshot?.() ?? {
      enabled: false,
      globalMode: 'read' as AutomationMode,
    };
    const tr = this.actions.getTransportStateSnapshot?.() ?? { state: 'STOP' as const };
    return {
      machineId: this.actions.getMachineId?.(),
      channelCount: this.actions.getChannelCount(),
      valuesByTarget,
      activeAutomationMode: auto.globalMode,
      automationEnabled: auto.enabled,
      transportState: tr.state,
      selectedChannelIndex: this.selectedChannelIndex,
      bankOffset: this.bankOffset,
      pickupWaitingMappingIds: Array.from(this.pickupWaiting),
      indicatorStates: {
        playing: tr.state === 'PLAY',
        stopped: tr.state === 'STOP',
        paused: tr.state === 'PAUSE',
        recording: tr.state === 'RECORD',
        punchActive: Boolean(tr.punchActive),
        automationEnabled: auto.enabled,
        automationMode: auto.globalMode,
      },
    };
  }

  private getTargetOutputPorts(): CaseMidiOutputPortLike[] {
    if (this.selectedOutputId === null) return [];
    const out: CaseMidiOutputPortLike[] = [];
    for (const [id, port] of this.outputPorts.entries()) {
      if (port.state === 'disconnected') continue;
      if (this.selectedOutputId === 'all' || id === this.selectedOutputId) {
        out.push(port);
      }
    }
    return out;
  }

  private isMappingUnderMotorizedHoldoff(
    mapping: CaseMidiMappingEntry,
    nowMs: number
  ): boolean {
    if (mapping.mode !== 'continuous') return false;
    const lastInbound = this.lastInboundContinuousAtMs.get(mapping.id);
    if (lastInbound !== undefined && nowMs - lastInbound < this.motorizedFeedbackHoldoffMs) {
      return true;
    }
    if (this.activeTouchTargets.has(mapping.target)) {
      return true;
    }
    const resolved = this.resolveChannelTarget(mapping.target);
    if (resolved) {
      const concreteKey = `ch:${resolved.channelIndex + 1}:${resolved.param}`;
      if (this.activeTouchTargets.has(concreteKey)) {
        return true;
      }
    }
    return false;
  }

  public sendFeedbackForTarget(
    target: CaseMidiControlTarget,
    normalizedValue: number,
    force = false
  ): number {
    if (!this.feedbackEnabled) return 0;
    const outputPorts = this.getTargetOutputPorts();
    if (outputPorts.length === 0) return 0;
    if (!this.isTargetSupported(target)) return 0;
    const norm = clamp01(normalizedValue);
    const nowMs = Date.now();
    let sentCount = 0;
    for (const mapping of this.mappings) {
      if (mapping.target !== target) continue;
      if (mapping.feedbackEnabled === false) continue;
      if (!force && this.isMappingUnderMotorizedHoldoff(mapping, nowMs)) continue;
      sentCount += this.sendFeedbackForMapping(mapping, norm, force, outputPorts);
    }
    return sentCount;
  }

  public syncFeedbackToController(forceAll = false): number {
    if (!this.feedbackEnabled) return 0;
    const outputPorts = this.getTargetOutputPorts();
    if (outputPorts.length === 0) return 0;
    const supportedMap = this.getSupportedAutomationTargetMap();
    const nowMs = Date.now();
    let sentCount = 0;
    for (const mapping of this.mappings) {
      if (mapping.feedbackEnabled === false) continue;
      if (!forceAll && this.isMappingUnderMotorizedHoldoff(mapping, nowMs)) continue;
      const v = this.resolveTargetCurrentNormalized(mapping.target, supportedMap);
      if (v === null) continue;
      sentCount += this.sendFeedbackForMapping(mapping, v, forceAll, outputPorts);
    }
    return sentCount;
  }

  private sendFeedbackForMapping(
    mapping: CaseMidiMappingEntry,
    targetNorm: number,
    force: boolean,
    outputPorts: readonly CaseMidiOutputPortLike[] = this.getTargetOutputPorts()
  ): number {
    if (outputPorts.length === 0) return 0;
    if (!force && this.lastFeedbackTargetNorm.get(mapping.id) === targetNorm) {
      return 0;
    }
    const ch = Math.max(0, Math.min(15, mapping.channel ?? 0));
    const msgType = mapping.messageType ?? 'cc';
    const isRelative = (mapping.ccEncoding ?? 'absolute') !== 'absolute';
    const rawNorm = isRelative
      ? clamp01(
          (targetNorm - clamp01(mapping.calibration?.minNormalized ?? 0)) /
            Math.max(
              1e-6,
              clamp01(mapping.calibration?.maxNormalized ?? 1) -
                clamp01(mapping.calibration?.minNormalized ?? 0)
            )
        )
      : invertMidiCalibration(targetNorm, mapping.calibration);
    const messages: Uint8Array[] = [];

    let sig = '';
    if (msgType === 'note') {
      const note = mapping.note ?? mapping.cc;
      const vel = targetNorm >= 0.5 ? 127 : 0;
      const status = vel > 0 ? 0x90 | ch : 0x80 | ch;
      const b1 = note & 0x7f;
      sig = `${status},${b1},${vel}`;
      if (!force && this.lastFeedbackSignature.get(mapping.id) === sig) {
        this.lastFeedbackTargetNorm.set(mapping.id, targetNorm);
        return 0;
      }
      messages.push(new Uint8Array([status, b1, vel]));
    } else if (msgType === 'pitch-bend') {
      const v14 = Math.max(0, Math.min(16383, Math.round(rawNorm * 16383)));
      const b0 = 0xe0 | ch;
      const b1 = v14 & 0x7f;
      const b2 = (v14 >> 7) & 0x7f;
      sig = `${b0},${b1},${b2}`;
      if (!force && this.lastFeedbackSignature.get(mapping.id) === sig) {
        this.lastFeedbackTargetNorm.set(mapping.id, targetNorm);
        return 0;
      }
      messages.push(new Uint8Array([b0, b1, b2]));
    } else if (typeof mapping.ccLsb === 'number') {
      const v14 = Math.max(0, Math.min(16383, Math.round(rawNorm * 16383)));
      const msb = (v14 >> 7) & 0x7f;
      const lsb = v14 & 0x7f;
      const b0 = 0xb0 | ch;
      const ccM = mapping.cc & 0x7f;
      const ccL = mapping.ccLsb & 0x7f;
      sig = `${b0},${ccM},${msb}|${b0},${ccL},${lsb}`;
      if (!force && this.lastFeedbackSignature.get(mapping.id) === sig) {
        this.lastFeedbackTargetNorm.set(mapping.id, targetNorm);
        return 0;
      }
      messages.push(new Uint8Array([b0, ccM, msb]));
      messages.push(new Uint8Array([b0, ccL, lsb]));
    } else {
      const v7 =
        mapping.mode === 'continuous'
          ? Math.max(0, Math.min(127, Math.round(rawNorm * 127)))
          : targetNorm >= 0.5
          ? 127
          : 0;
      const b0 = 0xb0 | ch;
      const b1 = mapping.cc & 0x7f;
      sig = `${b0},${b1},${v7}`;
      if (!force && this.lastFeedbackSignature.get(mapping.id) === sig) {
        this.lastFeedbackTargetNorm.set(mapping.id, targetNorm);
        return 0;
      }
      messages.push(new Uint8Array([b0, b1, v7]));
    }

    this.lastFeedbackSignature.set(mapping.id, sig);
    this.lastFeedbackTargetNorm.set(mapping.id, targetNorm);

    let deliveries = 0;
    this.isDispatchingFeedback = true;
    try {
      for (const port of outputPorts) {
        for (const msg of messages) {
          port.send(msg);
        }
        deliveries++;
      }
    } finally {
      this.isDispatchingFeedback = false;
    }
    return deliveries;
  }

  private getTargetLabelForLearn(target: CaseMidiControlTarget): string {
    const found = this.listAssignableTargets().find((t) => t.target === target);
    return found?.label ?? target;
  }

  /**
   * Processes raw MIDI bytes (7-bit CC, 14-bit CC MSB+LSB, Relative Encoders,
   * Pitch Bend, Note On/Off, MMC SysEx, or Automation touch Note On/Off).
   * Designed so physical Portastudio-inspired USB-MIDI hardware fader boxes plug in directly.
   */
  public handleMidiMessage(data: Uint8Array, sourceName?: string): boolean {
    if (this.isDispatchingFeedback) return false;
    if (!data || data.length < 2) return false;

    // 1. MIDI Machine Control (MMC) SysEx: F0 7F <deviceId> 06 <cmd> F7
    if (data.length >= 6 && data[0] === 0xf0 && data[1] === 0x7f && data[3] === 0x06) {
      const cmd = data[4];
      const prefix = sourceName ? `${sourceName} · ` : '';
      if (cmd === 0x01) {
        this.actions.stop();
        this.lastEventLabel = `${prefix}MMC STOP`;
        this.notify();
        return true;
      }
      if (cmd === 0x02 || cmd === 0x03) {
        this.actions.play();
        this.lastEventLabel = `${prefix}MMC PLAY`;
        this.notify();
        return true;
      }
      if (cmd === 0x04) {
        this.actions.fastForward();
        this.lastEventLabel = `${prefix}MMC FF`;
        this.notify();
        return true;
      }
      if (cmd === 0x05) {
        this.actions.rewind();
        this.lastEventLabel = `${prefix}MMC REW`;
        this.notify();
        return true;
      }
      if (cmd === 0x06) {
        this.actions.startRecord();
        this.lastEventLabel = `${prefix}MMC REC STROBE`;
        this.notify();
        return true;
      }
      if (cmd === 0x09) {
        this.actions.pause();
        this.lastEventLabel = `${prefix}MMC PAUSE`;
        this.notify();
        return true;
      }
      return false;
    }

    if (data.length < 3) return false;
    const statusType = data[0] & 0xf0;
    const midiChannel = data[0] & 0x0f;
    const d1 = data[1];
    const d2 = data[2];

    // 2. Pitch Bend (0xE0): 14-bit physical fader / wheel
    if (statusType === 0xe0) {
      if (this.learnTarget) {
        const targetToLearn = this.learnTarget;
        this.learnTarget = null;
        this.customMappingsModified = true;
        this.mappings = [
          ...this.mappings.filter(
            (m) =>
              m.target !== targetToLearn &&
              !(m.messageType === 'pitch-bend' && m.channel === midiChannel)
          ),
          {
            id: `midi-learn-${targetToLearn}`,
            cc: 0,
            messageType: 'pitch-bend',
            channel: midiChannel,
            target: targetToLearn,
            label: `${this.getTargetLabelForLearn(targetToLearn)} (Pitch Bend · Ch ${midiChannel + 1})`,
            mode: 'continuous',
            calibration: { resolution: '14bit' },
          },
        ];
        this.lastEventLabel = `Asignado ${targetToLearn} → Pitch Bend Ch ${midiChannel + 1}`;
        this.notify({ persisted: true });
        return true;
      }

      const mapping = this.mappings.find(
        (m) =>
          m.messageType === 'pitch-bend' &&
          (m.channel === undefined || m.channel === midiChannel)
      );
      if (!mapping) return false;
      if (!this.isTargetSupported(mapping.target)) return false;

      const val14 = ((d2 & 0x7f) << 7) | (d1 & 0x7f);
      const rawNorm = val14 === 8192 ? 0.5 : clamp01(val14 / 16383);
      const isCenter14 = val14 === 8192;
      const calibrated = applyMidiCalibration(rawNorm, mapping.calibration);
      if (!this.checkPickupTakeover(mapping, calibrated)) {
        this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}Pickup esperando ${mapping.target}`;
        this.notify();
        return true;
      }
      this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}PB ${val14} → ${mapping.target}`;
      if (mapping.mode === 'continuous') {
        this.lastInboundContinuousAtMs.set(mapping.id, Date.now());
      }
      this.applyMappingTarget(mapping, calibrated, d2, isCenter14);
      this.notify();
      return true;
    }

    // 3. Note On / Note Off (0x90 / 0x80): Learn, custom Note mappings, or Touch-Fader 104..110
    if (statusType === 0x90 || statusType === 0x80) {
      const note = d1;
      const vel = statusType === 0x90 ? d2 : 0;
      const isHigh = vel > 0;

      if (this.learnTarget && isHigh) {
        const targetToLearn = this.learnTarget;
        this.learnTarget = null;
        this.customMappingsModified = true;
        this.mappings = [
          ...this.mappings.filter(
            (m) =>
              m.target !== targetToLearn &&
              !(m.messageType === 'note' && (m.note ?? m.cc) === note && m.channel === midiChannel)
          ),
          {
            id: `midi-learn-${targetToLearn}`,
            cc: note,
            note,
            messageType: 'note',
            channel: midiChannel,
            target: targetToLearn,
            label: `${this.getTargetLabelForLearn(targetToLearn)} (Note ${note} · Ch ${midiChannel + 1})`,
            mode: inferMappingMode(targetToLearn),
          },
        ];
        this.lastEventLabel = `Asignado ${targetToLearn} → Note ${note}`;
        this.notify({ persisted: true });
        return true;
      }

      const noteMapping = this.mappings.find(
        (m) =>
          m.messageType === 'note' &&
          (m.note ?? m.cc) === note &&
          (m.channel === undefined || m.channel === midiChannel)
      );
      if (noteMapping) {
        if (!this.isTargetSupported(noteMapping.target)) return false;
        if (noteMapping.mode === 'momentary') {
          this.applyMappingTarget(noteMapping, isHigh ? 1 : 0, isHigh ? 127 : 0, false);
        } else if (noteMapping.mode === 'continuous') {
          this.lastInboundContinuousAtMs.set(noteMapping.id, Date.now());
          const calibrated = applyMidiCalibration(vel / 127, noteMapping.calibration);
          this.applyMappingTarget(noteMapping, calibrated, vel, vel === 64);
        } else if (isHigh) {
          this.applyMappingTarget(noteMapping, vel / 127, Math.max(64, vel), false);
        }
        this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}Note ${note} vel=${vel} → ${noteMapping.target}`;
        this.notify();
        return true;
      }

      // Legacy Touch-fader Note convention (Notes 104..110 for fader touch ch 1..6 + master)
      if (d1 >= 104 && d1 <= 109) {
        const chNum = d1 - 103;
        this.setTargetTouchState(`ch:${chNum}:fader`, isHigh);
        this.lastEventLabel = `Touch CH ${chNum} ${isHigh ? 'ON' : 'OFF'}`;
        this.notify();
        return true;
      }
      if (d1 === 110) {
        this.setTargetTouchState('master:fader', isHigh);
        this.lastEventLabel = `Touch Master ${isHigh ? 'ON' : 'OFF'}`;
        this.notify();
        return true;
      }
      return false;
    }

    if (statusType !== 0xb0) return false;
    const cc = d1;
    const value = d2;

    // 4. MIDI Learn (CC)
    if (this.learnTarget) {
      const targetToLearn = this.learnTarget;
      this.learnTarget = null;
      this.customMappingsModified = true;
      const mode = inferMappingMode(targetToLearn);
      this.mappings = [
        ...this.mappings.filter(
          (m) =>
            m.target !== targetToLearn &&
            !((m.messageType ?? 'cc') === 'cc' && m.cc === cc)
        ),
        {
          id: `midi-learn-${targetToLearn}`,
          cc,
          messageType: 'cc',
          channel: midiChannel,
          target: targetToLearn,
          label: `${this.getTargetLabelForLearn(targetToLearn)} (CC ${cc} · Ch ${midiChannel + 1})`,
          mode,
        },
      ];
      this.lastEventLabel = `Asignado ${targetToLearn} → CC ${cc}`;
      this.notify({ persisted: true });
      return true;
    }

    // 5a. Check if this CC is an LSB byte paired with a 14-bit MSB CC mapping
    const msbParent = this.mappings.find(
      (m) =>
        (m.messageType ?? 'cc') === 'cc' &&
        m.ccLsb === cc &&
        (m.channel === undefined || m.channel === midiChannel)
    );
    if (msbParent) {
      const cacheKey = `${midiChannel}:${msbParent.id}`;
      this.lsbCache.set(cacheKey, value & 0x7f);
      const cachedMsb = this.msbCache.get(cacheKey);
      if (cachedMsb !== undefined && this.isTargetSupported(msbParent.target)) {
        const val14 = ((cachedMsb & 0x7f) << 7) | (value & 0x7f);
        const rawNorm = clamp01(val14 / 16383);
        const isExactCenter = val14 === 8192 || (cachedMsb === 64 && value === 0);
        const calibrated = applyMidiCalibration(rawNorm, msbParent.calibration);
        if (msbParent.mode === 'continuous' && !this.checkPickupTakeover(msbParent, calibrated)) {
          this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}Pickup esperando ${msbParent.target}`;
          this.notify();
          return true;
        }
        this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}CC14 ${msbParent.cc}/${cc}=${val14} → ${msbParent.target}`;
        if (msbParent.mode === 'continuous') {
          this.lastInboundContinuousAtMs.set(msbParent.id, Date.now());
        }
        this.applyMappingTarget(msbParent, calibrated, cachedMsb, isExactCenter);
        this.notify();
      }
      return true;
    }

    // 5b. Standard 7-bit CC, 14-bit MSB CC, or Relative Encoder CC
    const mapping = this.mappings.find(
      (m) =>
        (m.messageType ?? 'cc') === 'cc' &&
        m.cc === cc &&
        (m.channel === undefined || m.channel === midiChannel)
    );
    if (!mapping) return false;
    if (!this.isTargetSupported(mapping.target)) return false;

    const ccEncoding = mapping.ccEncoding ?? 'absolute';
    if (ccEncoding !== 'absolute' && mapping.mode === 'continuous') {
      const current = this.resolveTargetCurrentNormalized(mapping.target) ?? 0.5;
      const rawDelta = decodeRelativeCcDelta(
        value,
        ccEncoding,
        mapping.calibration?.relativeStepScale ?? 1 / 127
      );
      const signedDelta = mapping.calibration?.invert ? -rawDelta : rawDelta;
      const outMin = clamp01(mapping.calibration?.minNormalized ?? 0);
      const outMax = Math.max(outMin, clamp01(mapping.calibration?.maxNormalized ?? 1));
      const nextNorm = Math.max(outMin, Math.min(outMax, clamp01(current + signedDelta)));
      this.pickupArmed.add(mapping.id);
      this.pickupWaiting.delete(mapping.id);
      this.lastInboundContinuousAtMs.set(mapping.id, Date.now());
      this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}ENC CC ${cc} Δ=${signedDelta >= 0 ? '+' : ''}${signedDelta.toFixed(3)} → ${mapping.target}`;
      this.applyMappingTarget(mapping, nextNorm, Math.round(nextNorm * 127), false);
      this.notify();
      return true;
    }

    let rawNorm: number;
    let isExactCenter = value === 64;
    if (typeof mapping.ccLsb === 'number') {
      const cacheKey = `${midiChannel}:${mapping.id}`;
      this.msbCache.set(cacheKey, value & 0x7f);
      const lsb = this.lsbCache.get(cacheKey) ?? 0;
      const val14 = ((value & 0x7f) << 7) | (lsb & 0x7f);
      rawNorm = clamp01(val14 / 16383);
      isExactCenter = val14 === 8192 || (value === 64 && lsb === 0);
    } else {
      rawNorm = clamp01(value / 127);
    }

    const calibrated = applyMidiCalibration(rawNorm, mapping.calibration);
    if (mapping.mode === 'continuous' && !this.checkPickupTakeover(mapping, calibrated)) {
      this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}Pickup esperando ${mapping.target}`;
      this.notify();
      return true;
    }

    this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}CC ${cc}=${value} → ${mapping.target}`;
    if (mapping.mode === 'continuous') {
      this.lastInboundContinuousAtMs.set(mapping.id, Date.now());
    }
    this.applyMappingTarget(mapping, calibrated, value, isExactCenter);
    this.notify();
    return true;
  }

  private checkPickupTakeover(
    mapping: CaseMidiMappingEntry,
    calibratedValue: number
  ): boolean {
    const mode = mapping.calibration?.takeoverMode ?? this.defaultTakeoverMode;
    if (mode !== 'pickup') {
      this.pickupWaiting.delete(mapping.id);
      return true;
    }

    const targetCur = this.resolveTargetCurrentNormalized(mapping.target);
    if (targetCur === null) {
      this.pickupArmed.add(mapping.id);
      this.pickupWaiting.delete(mapping.id);
      this.lastHardwareCalibratedNorm.set(mapping.id, calibratedValue);
      return true;
    }

    if (this.pickupArmed.has(mapping.id)) {
      // If software was changed externally away from last MIDI-applied value, re-arm pickup safely
      const lastApplied = this.lastBridgeAppliedNorm.get(mapping.id);
      if (
        lastApplied !== undefined &&
        Math.abs(targetCur - lastApplied) > 0.05 &&
        Math.abs(calibratedValue - targetCur) > 0.035
      ) {
        this.pickupArmed.delete(mapping.id);
        this.pickupWaiting.add(mapping.id);
        this.lastHardwareCalibratedNorm.set(mapping.id, calibratedValue);
        return false;
      }
      this.pickupWaiting.delete(mapping.id);
      this.lastHardwareCalibratedNorm.set(mapping.id, calibratedValue);
      return true;
    }

    const prevCalibrated = this.lastHardwareCalibratedNorm.get(mapping.id);
    this.lastHardwareCalibratedNorm.set(mapping.id, calibratedValue);

    const nearTarget = Math.abs(calibratedValue - targetCur) <= 0.035;
    const crossedTarget =
      prevCalibrated !== undefined &&
      ((prevCalibrated <= targetCur && calibratedValue >= targetCur) ||
        (prevCalibrated >= targetCur && calibratedValue <= targetCur));

    if (nearTarget || crossedTarget) {
      this.pickupArmed.add(mapping.id);
      this.pickupWaiting.delete(mapping.id);
      return true;
    }

    this.pickupWaiting.add(mapping.id);
    return false;
  }

  private resolveChannelTarget(
    target: CaseMidiControlTarget
  ): { channelIndex: number; param: CaseMidiChannelControlParam } | null {
    const chCount = this.actions.getChannelCount();
    if (target.startsWith('ch:')) {
      const parts = target.split(':');
      const chIndex = Number(parts[1]) - 1;
      const param = parts[2] as CaseMidiChannelControlParam;
      if (!Number.isInteger(chIndex) || chIndex < 0 || chIndex >= chCount) return null;
      return { channelIndex: chIndex, param };
    }
    if (target.startsWith('selected-ch:')) {
      const param = target.slice('selected-ch:'.length) as CaseMidiChannelControlParam;
      if (this.selectedChannelIndex < 0 || this.selectedChannelIndex >= chCount) return null;
      return { channelIndex: this.selectedChannelIndex, param };
    }
    if (target.startsWith('bank-ch:')) {
      const parts = target.split(':');
      const slotOneBased = Number(parts[1]);
      const param = parts[2] as CaseMidiChannelControlParam;
      const chIndex = this.bankOffset + (slotOneBased - 1);
      if (!Number.isInteger(slotOneBased) || chIndex < 0 || chIndex >= chCount) return null;
      return { channelIndex: chIndex, param };
    }
    return null;
  }

  private applyMappingTarget(
    mapping: CaseMidiMappingEntry,
    norm: number,
    raw7Bit: number,
    isExactCenter: boolean
  ): void {
    const target = mapping.target;
    if (
      mapping.mode !== 'continuous' &&
      mapping.mode !== 'momentary' &&
      raw7Bit < 64
    ) {
      return;
    }

    this.lastBridgeAppliedNorm.set(mapping.id, norm);

    switch (target) {
      case 'transport:play':
        this.actions.play();
        return;
      case 'transport:stop':
        this.actions.stop();
        return;
      case 'transport:pause':
        this.actions.pause();
        return;
      case 'transport:rewind':
        this.actions.rewind();
        return;
      case 'transport:fast-forward':
        this.actions.fastForward();
        return;
      case 'transport:zero-return':
        this.actions.zeroReturn();
        return;
      case 'transport:record':
        this.actions.startRecord();
        return;
      case 'transport:punch':
        this.actions.togglePunch();
        return;
      case 'master:fader':
        this.actions.setMasterFader(norm);
        return;
      case 'auxReturn:gain':
        this.actions.setAuxReturnGain(norm);
        return;
      case 'phones:level':
        this.actions.setPhonesLevel(norm);
        return;
      case 'automation:toggle-enabled':
        this.actions.toggleAutomationEnabled?.();
        return;
      case 'automation:cycle-mode':
        this.actions.cycleAutomationMode?.();
        return;
      case 'channel:select-prev':
        this.setSelectedChannel(this.selectedChannelIndex - 1);
        return;
      case 'channel:select-next':
        this.setSelectedChannel(this.selectedChannelIndex + 1);
        return;
      case 'bank:prev':
        this.setBankOffset(this.bankOffset - this.bankSize);
        return;
      case 'bank:next':
        this.setBankOffset(this.bankOffset + this.bankSize);
        return;
    }

    if (target.startsWith('automation:mode:')) {
      const mode = target.slice('automation:mode:'.length) as AutomationMode;
      this.actions.setAutomationMode?.(mode);
      return;
    }

    if (target.startsWith('channel:select:')) {
      const chNum = Number(target.slice('channel:select:'.length));
      if (Number.isInteger(chNum)) {
        this.setSelectedChannel(chNum - 1);
      }
      return;
    }

    if (target.startsWith('param:')) {
      const modelTarget = target.slice('param:'.length) as AutomationTargetKey;
      const meta = this.describeTargetBounds(modelTarget);
      let scaled: number;
      if (mapping.mode === 'toggle-on-high') {
        const cur = this.actions.getParameterValue?.(modelTarget) ?? meta.defaultValue;
        const mid = (meta.min + meta.max) * 0.5;
        scaled = cur >= mid ? meta.min : meta.max;
      } else if (mapping.mode === 'trigger-on-high') {
        scaled = meta.max;
      } else if (mapping.mode === 'momentary') {
        scaled = norm >= 0.5 ? meta.max : meta.min;
      } else if (isExactCenter && meta.min < 0 && Math.abs(meta.min + meta.max) < 1e-6) {
        scaled = 0;
      } else if (
        meta.interpolation === 'logarithmic' &&
        meta.min > 0 &&
        meta.max > meta.min
      ) {
        scaled = meta.min * Math.pow(meta.max / meta.min, norm);
      } else {
        scaled = meta.min + norm * (meta.max - meta.min);
      }
      this.actions.setParameterValue?.(modelTarget, scaled);
      return;
    }

    const chResolved = this.resolveChannelTarget(target);
    if (chResolved) {
      const { channelIndex: chIndex, param } = chResolved;
      const chNum = chIndex + 1;
      const cur = this.actions.getChannelState(chIndex);
      if (!cur) return;

      if (param === 'fader') {
        this.actions.setChannelFader(chIndex, norm);
      } else if (param === 'pan') {
        const pan = isExactCenter && !mapping.calibration?.invert ? 0 : norm * 2 - 1;
        this.actions.setChannelPan(chIndex, Math.max(-1, Math.min(1, pan)));
      } else if (param === 'mute') {
        const nextMute = mapping.mode === 'momentary' ? norm >= 0.5 : !cur.mute;
        this.actions.setChannelMute(chIndex, nextMute);
      } else if (param === 'solo') {
        const nextSolo = mapping.mode === 'momentary' ? norm >= 0.5 : !cur.solo;
        this.actions.setChannelSolo(chIndex, nextSolo);
      } else if (param === 'auxGain') {
        this.actions.setChannelAux1(chIndex, norm);
      } else if (param === 'aux2Gain') {
        this.actions.setChannelAux2(chIndex, norm);
      } else if (param === 'trim') {
        const meta = this.describeTargetBounds(`ch:${chNum}:trimDb`);
        const trimDb = meta.min + norm * (meta.max - meta.min);
        this.actions.setChannelTrimDb(chIndex, trimDb);
      } else if (param === 'eqLowMidGainDb') {
        const meta = this.describeTargetBounds(`ch:${chNum}:eqLowMidGainDb`);
        const db =
          isExactCenter && !mapping.calibration?.invert
            ? 0
            : meta.min + norm * (meta.max - meta.min);
        this.actions.setChannelEqLowGainDb(chIndex, db);
      } else if (param === 'eqMidHighGainDb') {
        const meta = this.describeTargetBounds(`ch:${chNum}:eqMidHighGainDb`);
        const db =
          isExactCenter && !mapping.calibration?.invert
            ? 0
            : meta.min + norm * (meta.max - meta.min);
        this.actions.setChannelEqHighGainDb(chIndex, db);
      } else if (param === 'recArmed') {
        this.actions.toggleChannelRecArm(chIndex);
      }
    }
  }
}
