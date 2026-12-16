import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import type { MonitoringMode } from '../../machines/Machine';
import type { SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import type {
  ClarionXd5500PlaybackHeadStage,
  ClarionXd5500RecordHeadStage,
} from '../../dsp/heads/ClarionXd5500HeadStage';
import type { PhysicalTapeHeadCoupler } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import type { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import type { TransportEngine } from '../../engine/TransportEngine';
import type { AutomationCurveEvaluator } from '../../session/CaseAutomation';
import {
  SOURCE_IDX_CH_BASE,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import type { TransportSnapshot } from '../../session/Session';
import {
  createDefaultClarion5500SystemSessionExtension,
} from '../../session/MachineSessionExtensions';
import type {
  Clarion5500InterconnectState,
  Clarion5500SystemSessionExtension,
  Clarion5500TelemetryData,
  Xa5500ChannelInputSource,
  Xa5500StereoDeckRecordSource,
  Xd5500ChannelMode,
} from './Clarion5500Types';
import {
  ClarionCreativeDspHooks,
  ClarionXa5500MixerUnit,
  Xa5500MixerInput,
} from './ClarionXa5500MixerUnit';
import { ClarionXa5500StereoDeck } from './ClarionXa5500StereoDeck';
import { ClarionXd5500RecorderUnit } from './ClarionXd5500RecorderUnit';

export interface Clarion5500MonitorChannelState {
  inputSource: Xa5500ChannelInputSource;
  fader: number;
  monitorLevel: number;
  mute: boolean;
  solo: boolean;
}

export interface Clarion5500MonitorDelayParams {
  monitoringMode?: MonitoringMode;
  xdPowerOn: boolean;
  xaPowerOn: boolean;
  speakerMonitorEnabled: boolean;
  hostPhonesLevel: number;
  xaPhonesLevel: number;
  monitorFromStereoDeck: boolean;
  xaMasterLevel: number;
  xdTracksToXaChannels: boolean;
  xdMixOutToXaAux: boolean;
  xdSendLoopToXaEcho: boolean;
  xdMixDownEnabled: boolean;
  xdOutputMasterLevel: number;
  xaEchoActive: boolean;
  xdChannelModes: readonly Xd5500ChannelMode[];
  xdIoLevels: readonly number[];
  xaChannels: readonly Clarion5500MonitorChannelState[];
  chInsertUpToPostEq: readonly number[];
  chPreFaderSendLatency?: readonly number[];
  chAllSendLatency?: readonly number[];
  hasChSendToMaster: readonly boolean[];
  hasChPreFaderSendToMaster?: readonly boolean[];
  masterOnlyDelaySamples: number;
}

export interface Clarion5500MonitorDelayBreakdown {
  activeMonitorPlaybackDelaySamples: number;
  activeMonitorInputChannelDelaySamples: number;
}

export function computeClarion5500MonitorDelayBreakdown(
  params: Clarion5500MonitorDelayParams
): Clarion5500MonitorDelayBreakdown {
  if (!params.xaPowerOn) {
    return {
      activeMonitorPlaybackDelaySamples: 0,
      activeMonitorInputChannelDelaySamples: 0,
    };
  }

  // En REMIX con PHONES del host en 0 (<= 0.005) y sin altavoces, Worklet/fallback entrega lineOut = masterOutL/R.
  const remixLineOutFallbackActive =
    !params.speakerMonitorEnabled &&
    params.monitoringMode === 'remix' &&
    params.hostPhonesLevel <= 0.005;

  const reachesXaPhonesOrSpeaker =
    params.speakerMonitorEnabled ||
    (params.hostPhonesLevel > 0.005 && params.xaPhonesLevel > 0.002);

  if (!reachesXaPhonesOrSpeaker && !remixLineOutFallbackActive) {
    return {
      activeMonitorPlaybackDelaySamples: 0,
      activeMonitorInputChannelDelaySamples: 0,
    };
  }

  let anySolo = false;
  for (let i = 0; i < 4; i++) {
    if (params.xaChannels[i]?.solo) {
      anySolo = true;
      break;
    }
  }

  let anyXdPlayActive = false;
  let anyXdRecActive = false;
  let anyXdSendActive = false;
  if (params.xdPowerOn) {
    for (let t = 0; t < 4; t++) {
      if ((params.xdIoLevels[t] ?? 0) <= 0.002) continue;
      const mode = params.xdChannelModes[t];
      if (mode === 'play') {
        anyXdPlayActive = true;
      } else if (mode === 'rec') {
        anyXdRecActive = true;
      } else if (mode === 'send') {
        anyXdSendActive = true;
      }
    }
  }

  let maxPlaybackDelay = 0;
  let maxInputDelay = 0;
  // lineOut (masterOutL/R) siempre viene de Master (ignora monitorFromStereoDeck y excluye monSendSum).
  const canHearMaster = remixLineOutFallbackActive || !params.monitorFromStereoDeck;

  for (let i = 0; i < 4; i++) {
    const ch = params.xaChannels[i];
    if (!ch || ch.mute || (anySolo && !ch.solo) || ch.inputSource === 'off') continue;

    let isTapePlayback = false;
    let isExternal = false;
    if (ch.inputSource === 'mic-line' || ch.inputSource === 'guitar-hi-z') {
      isExternal = true;
    } else if (ch.inputSource === 'aux') {
      if (params.xdMixOutToXaAux) {
        const mixOutOn =
          params.xdPowerOn && params.xdMixDownEnabled && params.xdOutputMasterLevel > 0.002;
        if (mixOutOn) {
          isTapePlayback = anyXdPlayActive;
          isExternal = anyXdRecActive;
        }
      } else {
        isExternal = true;
      }
    } else if (ch.inputSource === 'xd-tape') {
      if (params.xdPowerOn && params.xdTracksToXaChannels && (params.xdIoLevels[i] ?? 0) > 0.002) {
        const xdMode = params.xdChannelModes[i];
        if (xdMode === 'rec') {
          isExternal = true;
        } else if (xdMode === 'play' || (xdMode === 'send' && params.xdMixDownEnabled)) {
          isTapePlayback = true;
        }
      }
    }

    if (!isTapePlayback && !isExternal) continue;

    const faderOpen = ch.fader > 0.002;
    const viaDry = canHearMaster && faderOpen && params.xaMasterLevel > 0.002;
    const viaSend =
      canHearMaster &&
      (faderOpen
        ? Boolean(params.hasChSendToMaster[i])
        : Boolean(
            params.hasChPreFaderSendToMaster
              ? params.hasChPreFaderSendToMaster[i]
              : params.hasChSendToMaster[i]
          ));
    const viaMon = !remixLineOutFallbackActive && ch.monitorLevel > 0.002;
    if (!viaDry && !viaSend && !viaMon) continue;

    const chFullDelay = params.chInsertUpToPostEq[i] ?? 0;
    const sendChDelay = faderOpen
      ? (params.chAllSendLatency?.[i] ?? chFullDelay)
      : (params.chPreFaderSendLatency?.[i] ?? chFullDelay);

    const totalDelay = Math.max(
      viaDry ? chFullDelay + params.masterOnlyDelaySamples : 0,
      viaSend ? sendChDelay + params.masterOnlyDelaySamples : 0,
      viaMon ? chFullDelay : 0
    );

    if (isTapePlayback && totalDelay > maxPlaybackDelay) {
      maxPlaybackDelay = totalDelay;
    }
    if (isExternal && totalDelay > maxInputDelay) {
      maxInputDelay = totalDelay;
    }
  }

  if (
    canHearMaster &&
    params.xaMasterLevel > 0.002 &&
    params.xdPowerOn &&
    params.xdSendLoopToXaEcho &&
    params.xaEchoActive &&
    anyXdSendActive &&
    params.masterOnlyDelaySamples > maxPlaybackDelay
  ) {
    maxPlaybackDelay = params.masterOnlyDelaySamples;
  }

  return {
    activeMonitorPlaybackDelaySamples: maxPlaybackDelay,
    activeMonitorInputChannelDelaySamples: maxInputDelay,
  };
}

function isAudioBufferSilent(buf: Float32Array | null | undefined, count: number): boolean {
  if (!buf || count <= 0) return true;
  const len = Math.min(count, buf.length);
  for (let i = 0; i < len; i++) {
    const v = buf[i];
    if (!(v <= 1e-12 && v >= -1e-12)) return false;
  }
  return true;
}

export type ClarionStereoDeckCommand =
  | 'play'
  | 'record'
  | 'stop'
  | 'pause'
  | 'rewind'
  | 'fastForward'
  | 'zeroReturn'
  | 'resetZeroCounter'
  | 'seek'
  | 'apc';

export interface Clarion5500SystemBlockInput {
  extLineIn: readonly [
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
  ];
  creativeHooks?: ClarionCreativeDspHooks;
}

export interface Clarion5500SystemBlockOutput {
  stereoOutL: Float32Array;
  stereoOutR: Float32Array;
  preMasterOutL: Float32Array;
  preMasterOutR: Float32Array;
  phonesOutL: Float32Array;
  phonesOutR: Float32Array;
  speakerOutL: Float32Array;
  speakerOutR: Float32Array;
  channelInputTap: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  channelInputOverload: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  xdTrackOut: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
}

/**
 * Conjunto completo **Clarion XD-5500 + XA-5500 (1983)**.
 *
 * Acopla muestra a muestra sin realimentación inestable:
 *   - `XD-5500` (*4-Channel Sound Create Machine*, 2 cabezales, 3¾ ips, ±10% pitch, Dolby B)
 *   - `XA-5500` (*Hybrid Multi Mixing Machine*, 4ch + Graphic EQ 7b + Echo + 8-preset Rhythm + 30W/XS-5500)
 *   - `XA-5500 Stereo Mastering Deck` (2º cassette independiente, 1⅞/3¾ ips, ±15% pitch, 4 formulaciones, MPX, Rec Mute, APC 12p)
 * con integración de los módulos creativos universales C.A.S.E. (inserts, FX A/B, PRE/EQ intercambiables, medidores).
 */
export class Clarion5500System {
  public readonly sampleRate: number;
  public readonly xd5500: ClarionXd5500RecorderUnit;
  public readonly xa5500: ClarionXa5500MixerUnit;
  public readonly stereoDeck: ClarionXa5500StereoDeck;

  private interconnect: Clarion5500InterconnectState;
  private monitorFromStereoDeck = false;
  private stereoDeckRecordSource: Xa5500StereoDeckRecordSource = 'mixer-stereo';
  private speakerMonitorEnabled = false;
  private xaPhonesLevel = 0.7;
  private masterMeterMode: 'pre' | 'post' = 'post';
  private lastAppliedStereoDeckTransportSeq = -1;

  // Registros de realimentación de 1 muestra para lazos bidireccionales XD <-> XA <-> StereoDeck
  private readonly prevXdTrackOuts: [number, number, number, number] = [0, 0, 0, 0];
  private prevXdSendBus = 0;
  private prevXdMixOutL = 0;
  private prevXdMixOutR = 0;
  private prevDeckOutL = 0;
  private prevDeckOutR = 0;

  private readonly xaInputScratch: Xa5500MixerInput = {
    xdTrackOuts: [0, 0, 0, 0],
    extLineIn: [0, 0, 0, 0],
    xdSendBusIn: 0,
    xdMixOutL: 0,
    xdMixOutR: 0,
    xdMixOutConnected: false,
    stereoDeckPbL: 0,
    stereoDeckPbR: 0,
    monitorFromStereoDeck: false,
  };
  private readonly xdLedLevelsScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly xdLedPeaksScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly xaDeckMetersScratch: [number, number] = [0, 0];

  // Buffers preasignados por bloque para evitar 21 asignaciones por bloque en el hilo de audio
  private blockCap = 2048;
  private lastOutputFrameCount = -1;
  private stereoOutLBacking = new Float32Array(2048);
  private stereoOutRBacking = new Float32Array(2048);
  private preMasterOutLBacking = new Float32Array(2048);
  private preMasterOutRBacking = new Float32Array(2048);
  private phonesOutLBacking = new Float32Array(2048);
  private phonesOutRBacking = new Float32Array(2048);
  private speakerOutLBacking = new Float32Array(2048);
  private speakerOutRBacking = new Float32Array(2048);
  private readonly channelInputTapBacking: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(2048),
    new Float32Array(2048),
    new Float32Array(2048),
    new Float32Array(2048),
  ];
  private readonly channelInputOverloadBacking: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(2048),
    new Uint8Array(2048),
    new Uint8Array(2048),
    new Uint8Array(2048),
  ];
  private readonly xdTrackOutBacking: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(2048),
    new Float32Array(2048),
    new Float32Array(2048),
    new Float32Array(2048),
  ];
  private readonly channelInputTapViews: [Float32Array, Float32Array, Float32Array, Float32Array];
  private readonly channelInputOverloadViews: [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  private readonly xdTrackOutViews: [Float32Array, Float32Array, Float32Array, Float32Array];
  private readonly outputScratch: Clarion5500SystemBlockOutput;
  private automationEvaluator: AutomationCurveEvaluator | null = null;
  private silentDecayFrames = 0;
  private lastBlockIdleFastPath = false;

  // Scratch preasignado para cálculo de latencia activa sin asignaciones
  private readonly monXdModesScratch: [
    Xd5500ChannelMode,
    Xd5500ChannelMode,
    Xd5500ChannelMode,
    Xd5500ChannelMode,
  ] = ['play', 'play', 'play', 'play'];
  private readonly monXdIoScratch = new Float64Array(4);
  private readonly monXaChScratch: [
    Clarion5500MonitorChannelState,
    Clarion5500MonitorChannelState,
    Clarion5500MonitorChannelState,
    Clarion5500MonitorChannelState,
  ] = [
    { inputSource: 'xd-tape', fader: 0.75, monitorLevel: 0.7, mute: false, solo: false },
    { inputSource: 'xd-tape', fader: 0.75, monitorLevel: 0.7, mute: false, solo: false },
    { inputSource: 'xd-tape', fader: 0.75, monitorLevel: 0.7, mute: false, solo: false },
    { inputSource: 'xd-tape', fader: 0.75, monitorLevel: 0.7, mute: false, solo: false },
  ];
  private readonly monChEqLatScratch = [0, 0, 0, 0];
  private readonly monHasSendScratch = [false, false, false, false];
  private readonly monParamsScratch: Clarion5500MonitorDelayParams = {
    xdPowerOn: true,
    xaPowerOn: true,
    speakerMonitorEnabled: false,
    hostPhonesLevel: 0.7,
    xaPhonesLevel: 0.7,
    monitorFromStereoDeck: false,
    xaMasterLevel: 0.8,
    xdTracksToXaChannels: true,
    xdMixOutToXaAux: false,
    xdSendLoopToXaEcho: true,
    xdMixDownEnabled: false,
    xdOutputMasterLevel: 0.8,
    xaEchoActive: false,
    xdChannelModes: ['play', 'play', 'play', 'play'],
    xdIoLevels: [0.75, 0.75, 0.75, 0.75],
    xaChannels: [],
    chInsertUpToPostEq: [0, 0, 0, 0],
    hasChSendToMaster: [false, false, false, false],
    masterOnlyDelaySamples: 0,
  };

  constructor(options?: {
    sampleRate?: number;
    tapeMedium?: SparseTapeMedium;
    transport?: TransportEngine;
    secondaryTapeMedium?: SparseTapeMedium | null;
  }) {
    this.sampleRate = options?.sampleRate ?? PROJECT_SAMPLE_RATE;
    this.xd5500 = new ClarionXd5500RecorderUnit({
      sampleRate: this.sampleRate,
      tape: options?.tapeMedium,
      transport: options?.transport,
    });
    this.xa5500 = new ClarionXa5500MixerUnit(this.sampleRate);
    this.stereoDeck = new ClarionXa5500StereoDeck({
      sampleRate: this.sampleRate,
      tape: options?.secondaryTapeMedium ?? undefined,
    });

    this.channelInputTapViews = [
      this.channelInputTapBacking[0],
      this.channelInputTapBacking[1],
      this.channelInputTapBacking[2],
      this.channelInputTapBacking[3],
    ];
    this.channelInputOverloadViews = [
      this.channelInputOverloadBacking[0],
      this.channelInputOverloadBacking[1],
      this.channelInputOverloadBacking[2],
      this.channelInputOverloadBacking[3],
    ];
    this.xdTrackOutViews = [
      this.xdTrackOutBacking[0],
      this.xdTrackOutBacking[1],
      this.xdTrackOutBacking[2],
      this.xdTrackOutBacking[3],
    ];
    this.outputScratch = {
      stereoOutL: this.stereoOutLBacking,
      stereoOutR: this.stereoOutRBacking,
      preMasterOutL: this.preMasterOutLBacking,
      preMasterOutR: this.preMasterOutRBacking,
      phonesOutL: this.phonesOutLBacking,
      phonesOutR: this.phonesOutRBacking,
      speakerOutL: this.speakerOutLBacking,
      speakerOutR: this.speakerOutRBacking,
      channelInputTap: this.channelInputTapViews,
      channelInputOverload: this.channelInputOverloadViews,
      xdTrackOut: this.xdTrackOutViews,
    };

    const def = createDefaultClarion5500SystemSessionExtension();
    this.interconnect = { ...def.interconnect };
    this.applyLiveSessionExtension(def, true);
  }

  public reset(): void {
    this.xd5500.reset();
    this.xa5500.reset();
    this.stereoDeck.reset();
    this.prevXdTrackOuts.fill(0);
    this.prevXdSendBus = 0;
    this.prevXdMixOutL = 0;
    this.prevXdMixOutR = 0;
    this.prevDeckOutL = 0;
    this.prevDeckOutR = 0;
    this.silentDecayFrames = 0;
    this.lastBlockIdleFastPath = false;
  }

  public wasIdleFastPath(): boolean {
    return this.lastBlockIdleFastPath;
  }

  public isSpeakerMonitorEnabled(): boolean {
    return this.speakerMonitorEnabled;
  }

  public isMonitorFromStereoDeck(): boolean {
    return this.monitorFromStereoDeck;
  }

  public isXaPhonesActive(): boolean {
    return this.xaPhonesLevel > 0.005;
  }

  public getMasterMeterMode(): 'pre' | 'post' {
    return this.masterMeterMode;
  }

  public getInterconnectState(): Clarion5500InterconnectState {
    return this.interconnect;
  }

  public getActiveMonitorDelayBreakdown(
    routing: UniversalRoutingEngine,
    masterOnlyDelaySamples: number,
    hostPhonesLevel: number,
    monitoringMode: MonitoringMode = 'remix'
  ): Clarion5500MonitorDelayBreakdown {
    for (let i = 0; i < 4; i++) {
      this.monXdModesScratch[i] = this.xd5500.getChannelModeFast(i);
      this.monXdIoScratch[i] = this.xd5500.getChannelIoLevelFast(i);
      const xaCh = this.xa5500.getChannelStateFast(i);
      const dst = this.monXaChScratch[i];
      if (xaCh) {
        dst.inputSource = xaCh.inputSource;
        dst.fader = xaCh.fader;
        dst.monitorLevel = xaCh.monitorLevel;
        dst.mute = xaCh.mute;
        dst.solo = xaCh.solo;
      } else {
        dst.inputSource = 'off';
        dst.fader = 0;
        dst.monitorLevel = 0;
        dst.mute = true;
        dst.solo = false;
      }
      this.monChEqLatScratch[i] = routing.getChannelInsertLatencySamples(i + 1, 'post-eq');
      this.monChPreFaderSendLatScratch[i] = routing.getChannelSendToMasterLatencySamples(i + 1, false);
      this.monChAllSendLatScratch[i] = routing.getChannelSendToMasterLatencySamples(i + 1, true);
      this.monHasSendScratch[i] = routing.hasActiveSourceSendToMaster(SOURCE_IDX_CH_BASE + i, true);
      this.monHasPreFaderSendScratch[i] = routing.hasActiveSourceSendToMaster(
        SOURCE_IDX_CH_BASE + i,
        false
      );
    }

    const p = this.monParamsScratch;
    p.monitoringMode = monitoringMode;
    p.xdPowerOn = this.xd5500.isPowerOn();
    p.xaPowerOn = this.xa5500.isPowerOn();
    p.speakerMonitorEnabled = this.speakerMonitorEnabled;
    p.hostPhonesLevel = hostPhonesLevel;
    p.xaPhonesLevel = this.xa5500.getPhonesLevel();
    p.monitorFromStereoDeck = this.monitorFromStereoDeck;
    p.xaMasterLevel = this.xa5500.getMasterLevel();
    p.xdTracksToXaChannels = this.interconnect.xdTracksToXaChannels;
    p.xdMixOutToXaAux = this.interconnect.xdMixOutToXaAux;
    p.xdSendLoopToXaEcho = this.interconnect.xdSendLoopToXaEcho;
    p.xdMixDownEnabled = this.xd5500.isMixDownEnabled();
    p.xdOutputMasterLevel = this.xd5500.getOutputMasterLevel();
    p.xaEchoActive = this.xa5500.isEchoActive();
    p.xdChannelModes = this.monXdModesScratch;
    p.xdIoLevels = this.monXdIoScratch as unknown as readonly number[];
    p.xaChannels = this.monXaChScratch;
    p.chInsertUpToPostEq = this.monChEqLatScratch;
    p.chPreFaderSendLatency = this.monChPreFaderSendLatScratch;
    p.chAllSendLatency = this.monChAllSendLatScratch;
    p.hasChSendToMaster = this.monHasSendScratch;
    p.hasChPreFaderSendToMaster = this.monHasPreFaderSendScratch;
    p.masterOnlyDelaySamples = masterOnlyDelaySamples;

    return computeClarion5500MonitorDelayBreakdown(p);
  }

  public getActivePlaybackMonitorDelaySamples(
    routing: UniversalRoutingEngine,
    masterOnlyDelaySamples: number,
    hostPhonesLevel: number,
    monitoringMode: MonitoringMode = 'remix'
  ): number {
    return this.getActiveMonitorDelayBreakdown(
      routing,
      masterOnlyDelaySamples,
      hostPhonesLevel,
      monitoringMode
    ).activeMonitorPlaybackDelaySamples;
  }

  public setHeadCoupler(coupler: PhysicalTapeHeadCoupler | null): void {
    this.xd5500.setHeadCoupler(coupler);
    this.silentDecayFrames = 0;
  }

  public setPrimaryWriteProtected(protectedFlag: boolean): void {
    this.xd5500.setPrimaryWriteProtected(protectedFlag);
    this.silentDecayFrames = 0;
  }

  public setSecondaryWriteProtected(protectedFlag: boolean): void {
    this.stereoDeck.setSecondaryWriteProtected(protectedFlag);
    this.silentDecayFrames = 0;
  }

  public setAutomationEvaluator(evaluator: AutomationCurveEvaluator | null): void {
    this.automationEvaluator = evaluator;
    this.silentDecayFrames = 0;
  }

  public setCassetteProfile(
    formulationId: TapeFormulationId,
    biasOffset = 0.5,
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    calibrationTrimDb = 0
  ): void {
    this.xd5500.setTapeProfile(
      formulationId,
      biasOffset,
      coercivityRetention,
      defects,
      calibrationTrimDb
    );
    this.silentDecayFrames = 0;
  }

  public setSecondaryCassetteProfile(
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    writeProtected?: boolean,
    calibrationTrimDb = 0
  ): void {
    this.stereoDeck.setCassetteProfile(
      coercivityRetention,
      defects,
      writeProtected,
      calibrationTrimDb
    );
    this.silentDecayFrames = 0;
  }

  public setRecordCompensationSamples(samples: number): void {
    this.xd5500.setRecordCompensationSamples(samples);
    this.stereoDeck.setRecordCompensationSamples(samples);
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    this.xd5500.setTapeAgingRetentionFactor(factor);
    this.stereoDeck.setTapeAgingRetentionFactor(factor);
    this.silentDecayFrames = 0;
  }

  public dispatchStereoDeckCommand(command: ClarionStereoDeckCommand, value?: number): void {
    this.silentDecayFrames = 0;
    switch (command) {
      case 'play':
        this.stereoDeck.transport.pressPlay();
        break;
      case 'record':
        if (this.stereoDeck.isSecondaryWriteProtected()) {
          break;
        }
        this.stereoDeck.transport.pressRecord();
        break;
      case 'stop':
        this.stereoDeck.transport.pressStop();
        break;
      case 'pause':
        this.stereoDeck.transport.pressPause();
        break;
      case 'rewind':
        this.stereoDeck.transport.pressRewind();
        break;
      case 'fastForward':
        this.stereoDeck.transport.pressFastForward();
        break;
      case 'zeroReturn':
        this.stereoDeck.transport.pressZeroReturn();
        break;
      case 'resetZeroCounter':
        this.stereoDeck.transport.resetZeroCounter();
        break;
      case 'seek':
        if (typeof value === 'number' && Number.isFinite(value)) {
          this.stereoDeck.transport.seekToMeters(value);
        }
        break;
      case 'apc':
        if (typeof value === 'number' && Number.isFinite(value)) {
          this.stereoDeck.triggerApcSearch(value);
        }
        break;
    }
  }

  public applyLiveSessionExtension(
    ext: Clarion5500SystemSessionExtension,
    restoreDeckTransport = false
  ): void {
    this.xd5500.applySessionState(ext.xd5500);
    this.xa5500.applyState(ext.xa5500, restoreDeckTransport);
    this.stereoDeck.applyState(ext.xa5500.stereoDeck);
    if (restoreDeckTransport && ext.xa5500.stereoDeck.transportSnapshot) {
      this.stereoDeck.transport.restoreSnapshot(ext.xa5500.stereoDeck.transportSnapshot);
    }
    this.interconnect = { ...ext.interconnect };
    this.monitorFromStereoDeck = Boolean(ext.xa5500.stereoDeck.monitorFromDeck);
    this.stereoDeckRecordSource = ext.xa5500.stereoDeck.recordSource;
    this.speakerMonitorEnabled = Boolean(ext.xa5500.speakerMonitorEnabled);
    this.xaPhonesLevel =
      typeof ext.xa5500.phonesLevel === 'number' && Number.isFinite(ext.xa5500.phonesLevel)
        ? ext.xa5500.phonesLevel
        : 0.7;
    this.masterMeterMode = ext.xa5500.masterMeterMode === 'pre' ? 'pre' : 'post';
    if (this.lastAppliedStereoDeckTransportSeq < 0) {
      this.lastAppliedStereoDeckTransportSeq = 0;
    }
    this.silentDecayFrames = 0;
  }

  private ensureBlockOutputViews(frameCount: number): Clarion5500SystemBlockOutput {
    const safeCount = Math.max(0, frameCount);
    if (safeCount > this.blockCap) {
      this.blockCap = Math.max(safeCount, this.blockCap * 2);
      this.stereoOutLBacking = new Float32Array(this.blockCap);
      this.stereoOutRBacking = new Float32Array(this.blockCap);
      this.preMasterOutLBacking = new Float32Array(this.blockCap);
      this.preMasterOutRBacking = new Float32Array(this.blockCap);
      this.phonesOutLBacking = new Float32Array(this.blockCap);
      this.phonesOutRBacking = new Float32Array(this.blockCap);
      this.speakerOutLBacking = new Float32Array(this.blockCap);
      this.speakerOutRBacking = new Float32Array(this.blockCap);
      for (let i = 0; i < 4; i++) {
        this.channelInputTapBacking[i] = new Float32Array(this.blockCap);
        this.channelInputOverloadBacking[i] = new Uint8Array(this.blockCap);
        this.xdTrackOutBacking[i] = new Float32Array(this.blockCap);
      }
      this.lastOutputFrameCount = -1;
    }

    if (safeCount !== this.lastOutputFrameCount) {
      this.lastOutputFrameCount = safeCount;
      this.outputScratch.stereoOutL = this.stereoOutLBacking.subarray(0, safeCount);
      this.outputScratch.stereoOutR = this.stereoOutRBacking.subarray(0, safeCount);
      this.outputScratch.preMasterOutL = this.preMasterOutLBacking.subarray(0, safeCount);
      this.outputScratch.preMasterOutR = this.preMasterOutRBacking.subarray(0, safeCount);
      this.outputScratch.phonesOutL = this.phonesOutLBacking.subarray(0, safeCount);
      this.outputScratch.phonesOutR = this.phonesOutRBacking.subarray(0, safeCount);
      this.outputScratch.speakerOutL = this.speakerOutLBacking.subarray(0, safeCount);
      this.outputScratch.speakerOutR = this.speakerOutRBacking.subarray(0, safeCount);
      for (let i = 0; i < 4; i++) {
        this.channelInputTapViews[i] = this.channelInputTapBacking[i].subarray(0, safeCount);
        this.channelInputOverloadViews[i] = this.channelInputOverloadBacking[i].subarray(0, safeCount);
        this.xdTrackOutViews[i] = this.xdTrackOutBacking[i].subarray(0, safeCount);
      }
    }

    return this.outputScratch;
  }

  public processBlock(
    input: Clarion5500SystemBlockInput,
    frameCount: number
  ): Clarion5500SystemBlockOutput {
    const out = this.ensureBlockOutputViews(frameCount);
    const stereoOutL = out.stereoOutL;
    const stereoOutR = out.stereoOutR;
    const preMasterOutL = out.preMasterOutL;
    const preMasterOutR = out.preMasterOutR;
    const phonesOutL = out.phonesOutL;
    const phonesOutR = out.phonesOutR;
    const speakerOutL = out.speakerOutL;
    const speakerOutR = out.speakerOutR;
    const channelInputTap = this.channelInputTapViews;
    const channelInputOverload = this.channelInputOverloadViews;
    const xdTrackOut = this.xdTrackOutViews;

    const extScratch = this.xaInputScratch.extLineIn as [number, number, number, number];
    const xdTracksScratch = this.xaInputScratch.xdTrackOuts as [number, number, number, number];
    const hooks = input.creativeHooks;

    if (frameCount <= 0) {
      this.lastBlockIdleFastPath = false;
      return out;
    }

    const hasExtSignal =
      !isAudioBufferSilent(input.extLineIn[0], frameCount) ||
      !isAudioBufferSilent(input.extLineIn[1], frameCount) ||
      !isAudioBufferSilent(input.extLineIn[2], frameCount) ||
      !isAudioBufferSilent(input.extLineIn[3], frameCount);
    const prevLoopSilent =
      Math.abs(this.prevXdTrackOuts[0]) <= 1e-12 &&
      Math.abs(this.prevXdTrackOuts[1]) <= 1e-12 &&
      Math.abs(this.prevXdTrackOuts[2]) <= 1e-12 &&
      Math.abs(this.prevXdTrackOuts[3]) <= 1e-12 &&
      Math.abs(this.prevXdSendBus) <= 1e-12 &&
      Math.abs(this.prevXdMixOutL) <= 1e-12 &&
      Math.abs(this.prevXdMixOutR) <= 1e-12 &&
      Math.abs(this.prevDeckOutL) <= 1e-12 &&
      Math.abs(this.prevDeckOutR) <= 1e-12;
    const idleEligible =
      !hasExtSignal &&
      prevLoopSilent &&
      !this.automationEvaluator?.hasActiveLanes() &&
      !(hooks?.hasPendingActivity?.()) &&
      this.xd5500.isSettled() &&
      this.xa5500.isSettled() &&
      this.stereoDeck.isSettled();

    if (idleEligible && this.silentDecayFrames >= 512) {
      stereoOutL.fill(0);
      stereoOutR.fill(0);
      preMasterOutL.fill(0);
      preMasterOutR.fill(0);
      phonesOutL.fill(0);
      phonesOutR.fill(0);
      speakerOutL.fill(0);
      speakerOutR.fill(0);
      for (let c = 0; c < 4; c++) {
        channelInputTap[c].fill(0);
        channelInputOverload[c].fill(0);
        xdTrackOut[c].fill(0);
      }
      this.prevXdTrackOuts.fill(0);
      this.prevXdSendBus = 0;
      this.prevXdMixOutL = 0;
      this.prevXdMixOutR = 0;
      this.prevDeckOutL = 0;
      this.prevDeckOutR = 0;
      this.xd5500.advanceIdleFlashPhase(frameCount);
      this.lastBlockIdleFastPath = true;
      return out;
    }

    let anyNonSilentOut = false;

    for (let n = 0; n < frameCount; n++) {
      for (let c = 0; c < 4; c++) {
        const buf = input.extLineIn[c];
        extScratch[c] = buf && n < buf.length ? buf[n] : 0;
        xdTracksScratch[c] = this.interconnect.xdTracksToXaChannels ? this.prevXdTrackOuts[c] : 0;
      }

      this.xaInputScratch.xdSendBusIn = this.interconnect.xdSendLoopToXaEcho
        ? this.prevXdSendBus
        : 0;
      this.xaInputScratch.xdMixOutConnected = this.interconnect.xdMixOutToXaAux;
      this.xaInputScratch.xdMixOutL = this.interconnect.xdMixOutToXaAux
        ? this.prevXdMixOutL
        : 0;
      this.xaInputScratch.xdMixOutR = this.interconnect.xdMixOutToXaAux
        ? this.prevXdMixOutR
        : 0;
      this.xaInputScratch.stereoDeckPbL = this.prevDeckOutL;
      this.xaInputScratch.stereoDeckPbR = this.prevDeckOutR;
      this.xaInputScratch.monitorFromStereoDeck = this.monitorFromStereoDeck;

      const evaluator = this.automationEvaluator;
      if (evaluator && (n & 15) === 0 && evaluator.hasActiveLanes()) {
        evaluator.evaluateAtPosition(this.xd5500.transport.getPositionMeters());
        const mask = evaluator.activeMask;
        const vals = evaluator.values;
        for (let c = 0; c < 4; c++) {
          const base = c * 8;
          if (
            mask[base] ||
            mask[base + 1] ||
            mask[base + 2] ||
            mask[base + 3] ||
            mask[base + 5] ||
            mask[base + 6] ||
            mask[base + 7]
          ) {
            this.xa5500.setAutomationScalars(
              c,
              mask[base] ? vals[base] : undefined,
              mask[base + 1] ? vals[base + 1] : undefined,
              mask[base + 2] ? vals[base + 2] >= 0.5 : undefined,
              mask[base + 3] ? vals[base + 3] : undefined,
              mask[base + 5] ? vals[base + 5] : undefined,
              mask[base + 6] ? vals[base + 6] : mask[base + 7] ? vals[base + 7] : undefined
            );
          }
        }
        if (mask[96]) {
          this.xa5500.setAutomationMasterLevel(vals[96]);
        }
        const dynCount = evaluator.dynamicLaneCount;
        if (dynCount > 0) {
          const dKinds = evaluator.dynamicKinds;
          const dActive = evaluator.dynamicActiveMask;
          const dVals = evaluator.dynamicValues;
          const dArg0 = evaluator.dynamicArg0;
          const dArg1 = evaluator.dynamicArg1;
          for (let d = 0; d < dynCount; d++) {
            if (!dActive[d]) continue;
            const kind = dKinds[d];
            if (kind === 1) {
              // DYN_KIND_CH_EXT
              this.xa5500.setAutomationExtendedChannelScalar(dArg0[d], dArg1[d], dVals[d]);
            } else if (kind === 4) {
              // DYN_KIND_MASTER_EXT
              const code = dArg0[d];
              const v = dVals[d];
              if (code === 4) {
                this.xa5500.setAutomationGraphicEq(v >= 0.5);
              } else if (code === 5) {
                this.xa5500.setAutomationGraphicEq(undefined, dArg1[d], v);
              } else if (code === 7 || code === 9 || code === 10 || code === 11) {
                this.xa5500.echoUnit.setAutomationScalar(code, v);
              } else if (code === 12) {
                this.xa5500.setAutomationPhonesLevel(v);
              }
            }
          }
          hooks?.applyDynamicAutomation?.(evaluator);
        }
      }

      // 1. XA-5500 Mixer + 7-band Graphic EQ + Echo + Rhythm + C.A.S.E. Inserts/Master + XS-5500
      const xaOut = this.xa5500.processSample(this.xaInputScratch, hooks);

      for (let c = 0; c < 4; c++) {
        channelInputTap[c][n] = xaOut.channelInputTap[c];
        channelInputOverload[c][n] = xaOut.channelInputOverload[c] ? 1 : 0;
      }

      // 2. Ruta de bounce opcional: XA Master L/R -> XD-5500 RCA IN 1–4 (L->1/3, R->2/4)
      const rcaL = this.interconnect.xaMasterOutToXdRecord ? xaOut.masterOutL : 0;
      const rcaR = this.interconnect.xaMasterOutToXdRecord ? xaOut.masterOutR : 0;

      // 3. XD-5500 Grabador 4 pistas (3¾ ips, 2 cabezales, Dolby B)
      const xdOut = this.xd5500.processSample(
        extScratch[0],
        extScratch[1],
        extScratch[2],
        extScratch[3],
        rcaL,
        rcaR,
        rcaL,
        rcaR,
        true
      );

      for (let t = 0; t < 4; t++) {
        const s = xdOut.trackOuts[t];
        this.prevXdTrackOuts[t] = s;
        xdTrackOut[t][n] = s;
      }
      this.prevXdSendBus = xdOut.sendBusOut;
      this.prevXdMixOutL = xdOut.mixOutL;
      this.prevXdMixOutR = xdOut.mixOutR;

      // 4. Deck de cassette estéreo de masterización XA-5500
      const deckInL =
        this.stereoDeckRecordSource === 'xd-mix-out' ? xdOut.mixOutL : xaOut.masterOutL;
      const deckInR =
        this.stereoDeckRecordSource === 'xd-mix-out' ? xdOut.mixOutR : xaOut.masterOutR;
      const deckOut = this.stereoDeck.processSample(deckInL, deckInR, true);
      this.prevDeckOutL = deckOut.outL;
      this.prevDeckOutR = deckOut.outR;

      stereoOutL[n] = xaOut.masterOutL;
      stereoOutR[n] = xaOut.masterOutR;
      preMasterOutL[n] = xaOut.preMasterL;
      preMasterOutR[n] = xaOut.preMasterR;
      phonesOutL[n] = xaOut.phonesL + xdOut.phonesL;
      phonesOutR[n] = xaOut.phonesR + xdOut.phonesR;
      speakerOutL[n] = xaOut.speakerOutL;
      speakerOutR[n] = xaOut.speakerOutR;
      if (
        !anyNonSilentOut &&
        (Math.abs(xaOut.masterOutL) > 1e-12 ||
          Math.abs(xaOut.masterOutR) > 1e-12 ||
          Math.abs(phonesOutL[n]) > 1e-12 ||
          Math.abs(phonesOutR[n]) > 1e-12 ||
          Math.abs(xaOut.speakerOutL) > 1e-12 ||
          Math.abs(xaOut.speakerOutR) > 1e-12 ||
          Math.abs(this.prevXdTrackOuts[0]) > 1e-12 ||
          Math.abs(this.prevXdTrackOuts[1]) > 1e-12 ||
          Math.abs(this.prevXdTrackOuts[2]) > 1e-12 ||
          Math.abs(this.prevXdTrackOuts[3]) > 1e-12)
      ) {
        anyNonSilentOut = true;
      }
    }

    this.lastBlockIdleFastPath = false;
    if (idleEligible && !anyNonSilentOut) {
      this.silentDecayFrames += frameCount;
    } else {
      this.silentDecayFrames = 0;
    }

    return out;
  }

  public fillTelemetryData(target: Clarion5500TelemetryData): Clarion5500TelemetryData {
    this.xd5500.getLedLevels(this.xdLedLevelsScratch, this.xdLedPeaksScratch);
    this.stereoDeck.getDeckMeters(this.xaDeckMetersScratch);
    for (let i = 0; i < 4; i++) {
      target.xd12SegLevels[i] = this.xdLedLevelsScratch[i];
      target.xd12SegPeaks[i] = this.xdLedPeaksScratch[i];
    }
    target.xdRecordWaitingFlash = this.xd5500.isRecordWaitingFlashing();
    target.xaStereoDeckMeters[0] = this.xaDeckMetersScratch[0];
    target.xaStereoDeckMeters[1] = this.xaDeckMetersScratch[1];
    target.xaApcActive = this.stereoDeck.isApcSearching();
    target.xaApcDetectedGaps = this.stereoDeck.getDetectedProgramCount();
    target.rhythmDownbeatBarLed = this.xa5500.rhythmUnit.isDownbeatBarLedLit();
    target.rhythmCurrentStep = this.xa5500.rhythmUnit.getCurrentStep();
    if (!target.xaStereoDeckTransport) {
      target.xaStereoDeckTransport = this.stereoDeck.transport.getSnapshot();
    } else {
      this.stereoDeck.transport.fillSnapshot(target.xaStereoDeckTransport);
    }
    return target;
  }

  public getStereoDeckTransportSnapshot(target?: TransportSnapshot): TransportSnapshot {
    if (target) {
      return this.stereoDeck.transport.fillSnapshot(target);
    }
    return this.stereoDeck.transport.getSnapshot();
  }

  public getXd5500RecordHeadStage(trackIndex: number): ClarionXd5500RecordHeadStage | null {
    return this.xd5500.getRecordHeadStage(trackIndex);
  }

  public getXd5500PlaybackHeadStage(trackIndex: number): ClarionXd5500PlaybackHeadStage | null {
    return this.xd5500.getPlaybackHeadStage(trackIndex);
  }
}
