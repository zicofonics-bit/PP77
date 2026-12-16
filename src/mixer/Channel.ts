import { BaxandallEq144 } from '../dsp/equalizers/BaxandallEq144';
import type { ChannelEqualizer } from '../dsp/equalizers/ChannelEqualizer';
import { EqFostex250 } from '../dsp/equalizers/EqFostex250';
import { EqFostexX15 } from '../dsp/equalizers/EqFostexX15';
import { EqYamahaMm30 } from '../dsp/equalizers/EqYamahaMm30';
import { EqClarion5500 } from '../dsp/equalizers/EqClarion5500';
import { EqNoneBypass } from '../dsp/equalizers/EqNoneBypass';
import { ParametricEq244 } from '../dsp/equalizers/ParametricEq244';
import { ParametricEq246 } from '../dsp/equalizers/ParametricEq246';
import { BiquadFilter } from '../dsp/filters/BiquadFilter';
import { Preamp246 } from '../dsp/preamps/Preamp246';
import {
  type ChannelPreamp,
  createChannelPreamp,
  NOMINAL_0VU_INTERNAL,
} from '../dsp/preamps/TascamPreamp';
import {
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../machines/HardwareModuleCatalog';
import type { MachineId } from '../machines/Machine';
import type { EqualizerHardwareConfig, PreampHardwareConfig } from '../machines/MachineHardwareConfig';
import { UniversalRoutingEngine } from '../routing/UniversalRoutingEngine';
import { scaleExpAlphaFrom48k } from '../audio/AudioStandard';
import { ChannelMixerState } from '../session/Session';

export type AccessInsertType = 'bypass' | 'hpf-80hz' | 'soft-limiter' | 'warm-tilt';

export interface ChannelProcessOutput {
  preStageSample: number; // Post-Preamp + Access Send/Return
  preFaderPreInsert: number; // Post-Preamp before channel insert points
  postFaderPreInsert: number; // Post-Fader scaled clean preamp signal before channel inserts
  postEqFaderSample: number; // Post-EQ + Input Fader + post-fader inserts
  postFx1Sample: number; // Post-EQ after INSERT POST EQ 1 (and before INSERT POST EQ 2), pre-fader
  postFx1PostFader: number; // Post-EQ after INSERT POST EQ 1 scaled by channel fader (post-fader POST FX1 tap)
  postEqSample: number; // Post-EQ pre-fader tap (post inserts)
  busL: number;
  busR: number;
  directToTrack: number;
  cleanBusL: number;
  cleanBusR: number;
  cleanDirectToTrack: number;
  auxL: number;
  auxR: number;
  aux2L: number;
  aux2R: number;
}

const CHANNEL_ZERO_OUTPUT: ChannelProcessOutput = {
  preStageSample: 0,
  preFaderPreInsert: 0,
  postFaderPreInsert: 0,
  postEqFaderSample: 0,
  postFx1Sample: 0,
  postFx1PostFader: 0,
  postEqSample: 0,
  busL: 0,
  busR: 0,
  directToTrack: 0,
  cleanBusL: 0,
  cleanBusR: 0,
  cleanDirectToTrack: 0,
  auxL: 0,
  auxR: 0,
  aux2L: 0,
  aux2R: 0,
};


/**
 * Complete Portastudio Channel Strip DSP + Universal Insertion Hooks:
 *   Input (MIC/LINE | OFF | TAPE)
 *     -> [Insert: pre-preamp]
 *     -> Preamp + Trim (interchangeable per-channel hardware PRE module)
 *     -> [Insert: post-preamp / Access Send/Return]
 *     -> [Insert: pre-eq] -> Parametric or Baxandall Shelving EQ (interchangeable per-channel hardware EQ module) -> [Insert: post-eq]
 *     -> [Insert: pre-fader] -> Input Fader -> [Insert: post-fader]
 *     -> PAN -> BUS L / BUS R | [Insert: pre-record-bus] -> Direct Track
 */
export class MixerChannel {
  public preamp: ChannelPreamp;
  public eq: ChannelEqualizer;
  private readonly sampleRate: number;
  private readonly smoothCoeff: number;
  private readonly baseMachineId?: MachineId;
  private readonly basePreampConfig?: PreampHardwareConfig;
  private readonly baseEqualizerConfig?: EqualizerHardwareConfig;
  private readonly preampCache = new Map<string, ChannelPreamp>();
  private readonly eqCache = new Map<string, ChannelEqualizer>();
  private activePreampKey = '__base__';
  private activeEqKey = '__base__';
  private cleanRecordEq: ChannelEqualizer | null = null;
  private cleanRecordEqKey = '';
  private readonly insertHpf: BiquadFilter;
  private readonly insertTilt: BiquadFilter;
  private readonly auxFormat: 'mono' | 'stereo';
  private readonly outputScratch: ChannelProcessOutput = { ...CHANNEL_ZERO_OUTPUT };
  private readonly extraEqScratch: { highShelfGainDb: number; highShelfFreqHz?: number } = {
    highShelfGainDb: 0,
    highShelfFreqHz: 10000,
  };

  private insertType: AccessInsertType = 'bypass';
  private state: ChannelMixerState;

  private smoothedFader = 0.7;
  private smoothedPan = 0;
  private smoothedAuxGain = 0;
  private smoothedAuxPan = 0;
  private smoothedAux2Gain = 0;
  private smoothedAux2Pan = 0;
  private smoothedLineBGain = 0;
  private cachedFaderGain = 1;
  private cachedPanCos = Math.SQRT1_2;
  private cachedPanSin = Math.SQRT1_2;
  private cachedAuxCos = Math.SQRT1_2;
  private cachedAuxSin = Math.SQRT1_2;
  private cachedAux2Cos = Math.SQRT1_2;
  private cachedAux2Sin = Math.SQRT1_2;

  constructor(
    sampleRate: number,
    initialState: ChannelMixerState,
    hardware?: {
      machineId?: MachineId;
      preamp?: PreampHardwareConfig;
      equalizer?: EqualizerHardwareConfig;
      auxFormat?: 'mono' | 'stereo';
    }
  ) {
    this.sampleRate = sampleRate;
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
    this.baseMachineId = hardware?.machineId;
    this.basePreampConfig = hardware?.preamp;
    this.baseEqualizerConfig = hardware?.equalizer;

    const basePreamp = createChannelPreamp(sampleRate, hardware?.preamp);
    const baseEq = this.createEqualizerInstance(hardware?.equalizer);
    this.preampCache.set('__base__', basePreamp);
    this.eqCache.set('__base__', baseEq);

    this.preamp = basePreamp;
    this.eq = baseEq;
    this.auxFormat = hardware?.auxFormat ?? 'stereo';
    this.insertHpf = new BiquadFilter(sampleRate);
    this.insertTilt = new BiquadFilter(sampleRate);

    this.insertHpf.setParameters('highpass', 80, 0.707, 0, true);
    this.insertTilt.setParameters('highshelf', 2500, 0.707, -2.5, true);

    this.state = { ...initialState };
    this.applyState(initialState, true);
  }

  private createEqualizerInstance(eqConfig?: EqualizerHardwareConfig): ChannelEqualizer {
    if (eqConfig?.topology === 'none') {
      return new EqNoneBypass();
    }
    if (eqConfig?.topology === 'two-band-shelving') {
      return new BaxandallEq144(this.sampleRate, eqConfig);
    }
    if (eqConfig?.topology === 'two-band-shelf-peak') {
      return new EqFostex250(this.sampleRate, eqConfig);
    }
    if (eqConfig?.topology === 'single-band-high-shelf') {
      return new EqYamahaMm30(this.sampleRate, eqConfig);
    }
    if (eqConfig?.topology === 'two-band-bass-treble') {
      if (eqConfig.circuitModel === 'fostex-x15') {
        return new EqFostexX15(this.sampleRate, eqConfig);
      }
      return new EqClarion5500(this.sampleRate, eqConfig);
    }
    if (eqConfig?.circuitModel === 'tascam-246') {
      return new ParametricEq246(this.sampleRate, eqConfig);
    }
    return new ParametricEq244(this.sampleRate, eqConfig);
  }

  private resolvePreampInstance(preampModelId?: MachineId): boolean {
    const requestedKey =
      !preampModelId || (this.baseMachineId && preampModelId === this.baseMachineId)
        ? '__base__'
        : preampModelId;
    if (requestedKey === this.activePreampKey) {
      return false;
    }

    let instance = this.preampCache.get(requestedKey);
    if (!instance) {
      const resolved = resolvePreampModuleConfig(preampModelId, this.basePreampConfig);
      if (this.baseMachineId && resolved.modelId === this.baseMachineId) {
        instance = this.preampCache.get('__base__')!;
      } else {
        instance = createChannelPreamp(this.sampleRate, resolved.config);
      }
      this.preampCache.set(requestedKey, instance);
    }

    if (instance !== this.preamp) {
      instance.reset();
      this.preamp = instance;
      this.activePreampKey = requestedKey;
      return true;
    }
    this.activePreampKey = requestedKey;
    return false;
  }

  private resolveEqInstance(eqModelId?: MachineId): boolean {
    const requestedKey =
      !eqModelId || (this.baseMachineId && eqModelId === this.baseMachineId)
        ? '__base__'
        : eqModelId;
    if (requestedKey === this.activeEqKey) {
      return false;
    }

    let instance = this.eqCache.get(requestedKey);
    if (!instance) {
      const resolved = resolveEqualizerModuleConfig(eqModelId, this.baseEqualizerConfig);
      if (this.baseMachineId && resolved.modelId === this.baseMachineId) {
        instance = this.eqCache.get('__base__')!;
      } else {
        instance = this.createEqualizerInstance(resolved.config);
      }
      this.eqCache.set(requestedKey, instance);
    }

    if (instance !== this.eq) {
      instance.reset();
      this.eq = instance;
      this.activeEqKey = requestedKey;
      return true;
    }
    this.activeEqKey = requestedKey;
    return false;
  }

  public setAccessInsert(type: AccessInsertType): void {
    this.insertType = type;
  }

  public getAccessInsert(): AccessInsertType {
    return this.insertType;
  }

  public applyState(next: ChannelMixerState, immediate = false): void {
    this.state = { ...next };
    const preampSwapped = this.resolvePreampInstance(next.preampModelId);
    const eqSwapped = this.resolveEqInstance(next.eqModelId);

    this.preamp.setTrimDb(next.trimDb, immediate || preampSwapped);
    const extraEqBands =
      next.eqHighGainDb !== undefined || next.eqHighFreqHz !== undefined
        ? { highShelfGainDb: next.eqHighGainDb, highShelfFreqHz: next.eqHighFreqHz }
        : undefined;
    this.eq.update(
      next.eqLowMidFreqHz,
      next.eqLowMidGainDb,
      next.eqMidHighFreqHz,
      next.eqMidHighGainDb,
      immediate || eqSwapped,
      extraEqBands
    );
    if (this.cleanRecordEq) {
      if (this.cleanRecordEqKey !== this.activeEqKey) {
        const resolved = resolveEqualizerModuleConfig(next.eqModelId, this.baseEqualizerConfig);
        this.cleanRecordEq = this.createEqualizerInstance(resolved.config);
        this.cleanRecordEqKey = this.activeEqKey;
        this.cleanRecordEq.update(
          next.eqLowMidFreqHz,
          next.eqLowMidGainDb,
          next.eqMidHighFreqHz,
          next.eqMidHighGainDb,
          true,
          extraEqBands
        );
      } else {
        this.cleanRecordEq.update(
          next.eqLowMidFreqHz,
          next.eqLowMidGainDb,
          next.eqMidHighFreqHz,
          next.eqMidHighGainDb,
          immediate || eqSwapped,
          extraEqBands
        );
      }
    }
    if (immediate) {
      this.smoothedFader = next.fader;
      this.smoothedPan = next.pan;
      this.smoothedAuxGain = next.auxGain;
      this.smoothedAuxPan = next.auxPan;
      this.smoothedAux2Gain = next.aux2Gain ?? 0;
      this.smoothedAux2Pan = next.aux2Pan ?? 0;
      this.smoothedLineBGain = next.lineBGain ?? 0;
      this.cachedFaderGain =
        this.smoothedFader <= 0.005 ? 0 : Math.pow(this.smoothedFader / 0.7, 1.8);
      const panAngle = ((this.smoothedPan + 1) * Math.PI) / 4;
      this.cachedPanCos = Math.cos(panAngle);
      this.cachedPanSin = Math.sin(panAngle);
      const auxAngle = ((this.smoothedAuxPan + 1) * Math.PI) / 4;
      this.cachedAuxCos = Math.cos(auxAngle);
      this.cachedAuxSin = Math.sin(auxAngle);
      const aux2Angle = ((this.smoothedAux2Pan + 1) * Math.PI) / 4;
      this.cachedAux2Cos = Math.cos(aux2Angle);
      this.cachedAux2Sin = Math.sin(aux2Angle);
    }
  }

  /**
   * Zero-allocation scalar parameter update driven by C.A.S.E. Automation System.
   * Updates target parameters only so processSample() and filter coefficient smoothers
   * interpolate smoothly at 48 kHz without steps, clicks, or zipper noise.
   */
  public setAutomationScalars(
    fader?: number,
    pan?: number,
    auxGain?: number,
    aux2Gain?: number,
    eqLowGainDb?: number,
    eqHighGainDb?: number,
    eqAirGainDb?: number
  ): void {
    if (fader !== undefined) {
      this.state.fader = Math.max(0, Math.min(1, fader));
    }
    if (pan !== undefined) {
      this.state.pan = Math.max(-1, Math.min(1, pan));
    }
    if (auxGain !== undefined) {
      this.state.auxGain = Math.max(0, Math.min(1, auxGain));
    }
    if (aux2Gain !== undefined) {
      this.state.aux2Gain = Math.max(0, Math.min(1, aux2Gain));
    }
    if (
      eqLowGainDb !== undefined ||
      eqHighGainDb !== undefined ||
      eqAirGainDb !== undefined
    ) {
      const prevLow = this.state.eqLowMidGainDb;
      const prevHigh = this.state.eqMidHighGainDb;
      const prevAir = this.state.eqHighGainDb;
      const nextLow = eqLowGainDb !== undefined ? eqLowGainDb : prevLow;
      const nextHigh = eqHighGainDb !== undefined ? eqHighGainDb : prevHigh;
      const nextAir = eqAirGainDb !== undefined ? eqAirGainDb : prevAir;
      const changed =
        Math.abs(nextLow - prevLow) > 1e-5 ||
        Math.abs(nextHigh - prevHigh) > 1e-5 ||
        (nextAir !== undefined && Math.abs(nextAir - (prevAir ?? nextAir)) > 1e-5) ||
        (prevAir === undefined && nextAir !== undefined);
      if (changed) {
        this.state.eqLowMidGainDb = nextLow;
        this.state.eqMidHighGainDb = nextHigh;
        if (nextAir !== undefined) this.state.eqHighGainDb = nextAir;
        let extraEq: { highShelfGainDb: number; highShelfFreqHz?: number } | undefined;
        if (nextAir !== undefined) {
          this.extraEqScratch.highShelfGainDb = nextAir;
          this.extraEqScratch.highShelfFreqHz = this.state.eqHighFreqHz;
          extraEq = this.extraEqScratch;
        }
        this.eq.update(
          this.state.eqLowMidFreqHz,
          nextLow,
          this.state.eqMidHighFreqHz,
          nextHigh,
          false,
          extraEq
        );
        this.cleanRecordEq?.update(
          this.state.eqLowMidFreqHz,
          nextLow,
          this.state.eqMidHighFreqHz,
          nextHigh,
          false,
          extraEq
        );
      }
    }
  }

  public setAutomationExtendedScalar(paramCode: number, value: number): void {
    if (!Number.isFinite(value)) return;
    if (paramCode === 2) {
      // trimDb
      if (Math.abs(value - this.state.trimDb) <= 1e-5) return;
      this.state.trimDb = value;
      this.preamp.setTrimDb(value, false);
    } else if (paramCode === 3) {
      // lineBGain
      this.state.lineBGain = Math.max(0, Math.min(1, value));
    } else if (paramCode === 4) {
      // auxPan
      this.state.auxPan = Math.max(-1, Math.min(1, value));
    } else if (paramCode === 5) {
      // auxMode (discrete switch)
      this.state.auxMode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
    } else if (paramCode === 6) {
      // aux2Pan
      this.state.aux2Pan = Math.max(-1, Math.min(1, value));
    } else if (paramCode === 7) {
      // aux2Mode (discrete switch)
      this.state.aux2Mode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
    } else if (paramCode === 8 || paramCode === 9 || paramCode === 10) {
      if (paramCode === 8) {
        if (Math.abs(value - this.state.eqLowMidFreqHz) <= 1e-3) return;
        this.state.eqLowMidFreqHz = value;
      } else if (paramCode === 9) {
        if (Math.abs(value - this.state.eqMidHighFreqHz) <= 1e-3) return;
        this.state.eqMidHighFreqHz = value;
      } else {
        const curHigh = this.state.eqHighFreqHz ?? 10000;
        if (Math.abs(value - curHigh) <= 1e-3) return;
        this.state.eqHighFreqHz = value;
      }
      let extraEq: { highShelfGainDb: number; highShelfFreqHz?: number } | undefined;
      if (this.state.eqHighGainDb !== undefined) {
        this.extraEqScratch.highShelfGainDb = this.state.eqHighGainDb;
        this.extraEqScratch.highShelfFreqHz = this.state.eqHighFreqHz;
        extraEq = this.extraEqScratch;
      }
      this.eq.update(
        this.state.eqLowMidFreqHz,
        this.state.eqLowMidGainDb,
        this.state.eqMidHighFreqHz,
        this.state.eqMidHighGainDb,
        false,
        extraEq
      );
      this.cleanRecordEq?.update(
        this.state.eqLowMidFreqHz,
        this.state.eqLowMidGainDb,
        this.state.eqMidHighFreqHz,
        this.state.eqMidHighGainDb,
        false,
        extraEq
      );
    }
  }

  public getState(): ChannelMixerState {
    return this.state;
  }

  public isSettled(): boolean {
    if (this.state.inputSelect === 'off') {
      return true;
    }
    return (
      this.smoothedFader === this.state.fader &&
      this.smoothedPan === this.state.pan &&
      this.smoothedAuxGain === this.state.auxGain &&
      this.smoothedAuxPan === this.state.auxPan &&
      this.smoothedAux2Gain === (this.state.aux2Gain ?? 0) &&
      this.smoothedAux2Pan === (this.state.aux2Pan ?? 0) &&
      this.smoothedLineBGain === (this.state.lineBGain ?? 0)
    );
  }

  public reset(): void {
    this.preamp.reset();
    this.eq.reset();
    this.cleanRecordEq?.reset();
    this.insertHpf.resetState();
    this.insertTilt.resetState();
  }

  private processLegacyAccessInsert(x: number): number {
    switch (this.insertType) {
      case 'bypass':
        return x;
      case 'hpf-80hz':
        return this.insertHpf.processSample(x);
      case 'warm-tilt':
        return this.insertTilt.processSample(x);
      case 'soft-limiter': {
        const thresh = NOMINAL_0VU_INTERNAL * 2.2;
        if (Math.abs(x) <= thresh) return x;
        return Math.sign(x) * (thresh + thresh * 0.5 * Math.tanh((Math.abs(x) - thresh) / thresh));
      }
    }
  }

  public processSample(
    rawInput: number,
    routingEngine?: UniversalRoutingEngine,
    channelNumber?: number
  ): ChannelProcessOutput {
    if (this.state.inputSelect === 'off') {
      return CHANNEL_ZERO_OUTPUT;
    }

    const chNum = channelNumber ?? this.state.id;
    const chIdx = chNum - 1;
    const chMask = routingEngine ? routingEngine.getChannelInsertMask(chIdx) : 0;
    const hasInserts = chMask !== 0;

    const prePreampSig =
      (chMask & 1) !== 0
        ? routingEngine!.processChannelPoint(chIdx, 0, rawInput)
        : rawInput;

    const targetLineBGain = this.state.lineBGain ?? 0;
    if (this.smoothedLineBGain !== targetLineBGain) {
      const diff = targetLineBGain - this.smoothedLineBGain;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedLineBGain = targetLineBGain;
      } else {
        this.smoothedLineBGain += diff * this.smoothCoeff;
      }
    }

    // In TAPE mode, tape output enters post-Trim at nominal 0 VU; in LINE B (Ch 5-6 on 246),
    // signal enters the dedicated 28 kΩ Line B input stage controlled by smoothedLineBGain
    let preamped: number;
    if (this.state.inputSelect === 'line-b') {
      const lineBScale = this.smoothedLineBGain <= 0.005 ? 0 : this.smoothedLineBGain * 1.43;
      preamped =
        this.preamp instanceof Preamp246
          ? this.preamp.processLineBSample(prePreampSig, lineBScale)
          : this.preamp.processSample(prePreampSig, false) * lineBScale;
    } else {
      preamped = this.preamp.processSample(prePreampSig, this.state.inputSelect === 'mic-line');
    }

    const postAccess =
      (chMask & 2) !== 0
        ? routingEngine!.processChannelPoint(chIdx, 1, preamped)
        : routingEngine
        ? preamped
        : this.processLegacyAccessInsert(preamped);

    const preEqSig =
      (chMask & 4) !== 0
        ? routingEngine!.processChannelPoint(chIdx, 2, postAccess)
        : postAccess;

    const eqOut = this.eq.processSample(preEqSig);

    const postEqSig =
      (chMask & 8) !== 0
        ? routingEngine!.processChannelPostEq(chIdx, eqOut)
        : eqOut;
    const postFx1Sig =
      (chMask & 8) !== 0
        ? routingEngine!.getChannelPostFx1Tap(chIdx)
        : eqOut;

    const preFaderSig =
      (chMask & 16) !== 0
        ? routingEngine!.processChannelPoint(chIdx, 4, postEqSig)
        : postEqSig;

    if (this.smoothedFader !== this.state.fader) {
      const diff = this.state.fader - this.smoothedFader;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedFader = this.state.fader;
      } else {
        this.smoothedFader += diff * 0.015;
      }
      this.cachedFaderGain =
        this.smoothedFader <= 0.005 ? 0 : Math.pow(this.smoothedFader / 0.7, 1.8);
    }

    if (this.smoothedPan !== this.state.pan) {
      const diff = this.state.pan - this.smoothedPan;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedPan = this.state.pan;
      } else {
        this.smoothedPan += diff * 0.015;
      }
      const panAngle = ((this.smoothedPan + 1) * Math.PI) / 4;
      this.cachedPanCos = Math.cos(panAngle);
      this.cachedPanSin = Math.sin(panAngle);
    }

    if (this.smoothedAuxGain !== this.state.auxGain) {
      const diff = this.state.auxGain - this.smoothedAuxGain;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedAuxGain = this.state.auxGain;
      } else {
        this.smoothedAuxGain += diff * 0.015;
      }
    }

    if (this.smoothedAuxPan !== this.state.auxPan) {
      const diff = this.state.auxPan - this.smoothedAuxPan;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedAuxPan = this.state.auxPan;
      } else {
        this.smoothedAuxPan += diff * 0.015;
      }
      const auxAngle = ((this.smoothedAuxPan + 1) * Math.PI) / 4;
      this.cachedAuxCos = Math.cos(auxAngle);
      this.cachedAuxSin = Math.sin(auxAngle);
    }

    const targetAux2Gain = this.state.aux2Gain ?? 0;
    if (this.smoothedAux2Gain !== targetAux2Gain) {
      const diff = targetAux2Gain - this.smoothedAux2Gain;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedAux2Gain = targetAux2Gain;
      } else {
        this.smoothedAux2Gain += diff * 0.015;
      }
    }

    const targetAux2Pan = this.state.aux2Pan ?? 0;
    if (this.smoothedAux2Pan !== targetAux2Pan) {
      const diff = targetAux2Pan - this.smoothedAux2Pan;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedAux2Pan = targetAux2Pan;
      } else {
        this.smoothedAux2Pan += diff * 0.015;
      }
      const aux2Angle = ((this.smoothedAux2Pan + 1) * Math.PI) / 4;
      this.cachedAux2Cos = Math.cos(aux2Angle);
      this.cachedAux2Sin = Math.sin(aux2Angle);
    }

    const faderGain = this.cachedFaderGain;
    const faderRawOut = preFaderSig * faderGain;
    const postFaderPreInsert = preamped * faderGain;

    const postFader =
      (chMask & 32) !== 0
        ? routingEngine!.processChannelPoint(chIdx, 5, faderRawOut)
        : faderRawOut;

    // Equal-power stereo pan into BUS L / BUS R
    const busL = postFader * this.cachedPanCos;
    const busR = postFader * this.cachedPanSin;

    // AUX 1 Send (Stereo on 244/246, Mono on 144; PRE takes before EQ & Fader, POST takes after EQ & Fader)
    let auxL = 0;
    let auxR = 0;
    if (this.state.auxMode !== 'off' && this.smoothedAuxGain > 0.001) {
      const auxSrc = this.state.auxMode === 'pre' ? postAccess : postFader;
      const auxAmp = auxSrc * this.smoothedAuxGain;
      if (this.auxFormat === 'mono') {
        auxL = auxAmp;
        auxR = auxAmp;
      } else {
        auxL = auxAmp * this.cachedAuxCos;
        auxR = auxAmp * this.cachedAuxSin;
      }
    }

    // AUX 2 / EFF 2-MON Send (CATSAM 246)
    let aux2L = 0;
    let aux2R = 0;
    const aux2Mode = this.state.aux2Mode ?? 'off';
    if (aux2Mode !== 'off' && this.smoothedAux2Gain > 0.001) {
      const aux2Src = aux2Mode === 'pre' ? postAccess : postFader;
      const aux2Amp = aux2Src * this.smoothedAux2Gain;
      if (this.auxFormat === 'mono') {
        aux2L = aux2Amp;
        aux2R = aux2Amp;
      } else {
        aux2L = aux2Amp * this.cachedAux2Cos;
        aux2R = aux2Amp * this.cachedAux2Sin;
      }
    }

    const directToTrack =
      (chMask & 64) !== 0
        ? routingEngine!.processChannelPoint(chIdx, 6, postFader)
        : postFader;

    let cleanDirectToTrack = directToTrack;
    let cleanBusL = busL;
    let cleanBusR = busR;
    if (hasInserts && routingEngine && !routingEngine.shouldPrintChannelInsertsToRecord()) {
      let cleanEqOut = eqOut;
      if ((chMask & 7) !== 0) {
        if (!this.cleanRecordEq || this.cleanRecordEqKey !== this.activeEqKey) {
          const resolved = resolveEqualizerModuleConfig(this.state.eqModelId, this.baseEqualizerConfig);
          this.cleanRecordEq = this.createEqualizerInstance(resolved.config);
          this.cleanRecordEqKey = this.activeEqKey;
          this.cleanRecordEq.update(
            this.state.eqLowMidFreqHz,
            this.state.eqLowMidGainDb,
            this.state.eqMidHighFreqHz,
            this.state.eqMidHighGainDb,
            true,
            this.state.eqHighGainDb !== undefined || this.state.eqHighFreqHz !== undefined
              ? { highShelfGainDb: this.state.eqHighGainDb, highShelfFreqHz: this.state.eqHighFreqHz }
              : undefined
          );
        }
        cleanEqOut = this.cleanRecordEq.processSample(preamped);
      }
      cleanDirectToTrack = cleanEqOut * faderGain;
      cleanBusL = cleanDirectToTrack * this.cachedPanCos;
      cleanBusR = cleanDirectToTrack * this.cachedPanSin;
    }

    const out = this.outputScratch;
    out.preStageSample = postAccess;
    out.preFaderPreInsert = preamped;
    out.postFaderPreInsert = postFaderPreInsert;
    out.postEqFaderSample = postFader;
    out.postFx1Sample = postFx1Sig;
    out.postFx1PostFader = postFx1Sig * faderGain;
    out.postEqSample = preFaderSig;
    out.busL = busL;
    out.busR = busR;
    out.directToTrack = directToTrack;
    out.cleanBusL = cleanBusL;
    out.cleanBusR = cleanBusR;
    out.cleanDirectToTrack = cleanDirectToTrack;
    out.auxL = auxL;
    out.auxR = auxR;
    out.aux2L = aux2L;
    out.aux2R = aux2R;
    return out;
  }
}
