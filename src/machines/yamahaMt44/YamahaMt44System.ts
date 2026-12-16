import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import type { MonitoringMode } from '../../machines/Machine';
import type { SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import type { CassetteLengthCode } from '../../cassette/CassetteFormat';
import type { PhysicalTapeHeadCoupler } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import type { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import {
  SOURCE_IDX_CH_BASE,
  SOURCE_IDX_TAPE_BASE,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import type { AutomationCurveEvaluator } from '../../session/CaseAutomation';
import {
  createDefaultMm30SessionState,
  Mm30ChannelInputSource,
  Mm30CreativeDspHooks,
  Mm30MixerUnit,
  Mm30ProcessSampleInput,
  Mm30SessionState,
} from './Mm30MixerUnit';
import { Mt44RecorderUnit, Mt44SampleFrameOut } from './Mt44RecorderUnit';
import {
  createDefaultPb44SessionState,
  Pb44AccessoryProcessor,
  Pb44PatchbayUnit,
  Pb44SessionState,
} from './Pb44PatchbayUnit';
import type {
  Mt44RecorderSessionState,
  Mt44RecorderSnapshot,
  Mt44TrackIndex,
  Mt44TrackMode,
  YamahaMt44SystemSessionExtension,
} from './YamahaMt44Types';

export interface YamahaMt44MonitorChannelState {
  inputSource: Mm30ChannelInputSource;
  fader: number;
  mute: boolean;
}

export interface YamahaMt44MonitorDelayParams {
  monitoringMode: MonitoringMode;
  hostPhonesLevel: number;
  mm30PhonesLevel: number;
  mm30MasterFader: number;
  hasReflectiveFoil: boolean;
  mt44TrackModes: readonly Mt44TrackMode[];
  pb44ReplayCordSourceIdx: readonly number[];
  mm30Channels: readonly YamahaMt44MonitorChannelState[];
  tapePlaybackInsertLatency: readonly number[];
  channelInsertUpToPreFader: readonly number[];
  chPreFaderSendLatency?: readonly number[];
  channelInsertAll: readonly number[];
  hasTapeDirectSendToMaster: readonly boolean[];
  hasChPreFaderSendToMaster: readonly boolean[];
  mainBusAndMasterDelaySamples: number;
}

export interface YamahaMt44MonitorDelayBreakdown {
  activeMonitorPlaybackDelaySamples: number;
  activeMonitorInputChannelDelaySamples: number;
}

export function computeYamahaMt44MonitorDelayBreakdown(
  params: YamahaMt44MonitorDelayParams
): YamahaMt44MonitorDelayBreakdown {
  // En modo CUE, el monitor procede directo de mt44PhonesL/R (pre-PB44, pre-MM30 y pre-Master).
  if (params.monitoringMode === 'cue' || params.mm30MasterFader <= 0.001) {
    return {
      activeMonitorPlaybackDelaySamples: 0,
      activeMonitorInputChannelDelaySamples: 0,
    };
  }

  // En REMIX con PHONES del host en 0 (<= 0.005), Worklet/fallback entrega STEREO OUT (lineOut) post-Master.
  const remixLineOutFallbackActive =
    params.monitoringMode === 'remix' && params.hostPhonesLevel <= 0.005;
  if (
    !remixLineOutFallbackActive &&
    (params.hostPhonesLevel <= 0.005 || params.mm30PhonesLevel <= 0.001)
  ) {
    return {
      activeMonitorPlaybackDelaySamples: 0,
      activeMonitorInputChannelDelaySamples: 0,
    };
  }

  let maxPlaybackDelay = 0;
  let maxInputDelay = 0;

  for (let c = 0; c < 4; c++) {
    const cordIdx = params.pb44ReplayCordSourceIdx[c] ?? -1;
    // cordIdx < 0: normalizado MT44 LINE OUT (c+1); 6..9: parcheado desde MT44 LINE OUT (1..4); 0..5: entrada desde MM30 (0 en replay)
    const srcTrackIdx = cordIdx < 0 ? c : cordIdx >= 6 ? cordIdx - 6 : -1;
    const tapeTrackValid =
      srcTrackIdx >= 0 &&
      srcTrackIdx < 4 &&
      (params.hasReflectiveFoil || srcTrackIdx < 2) &&
      params.mt44TrackModes[srcTrackIdx] !== 'rec';

    const tapePbLat = params.tapePlaybackInsertLatency[c] ?? 0;

    if (tapeTrackValid && params.hasTapeDirectSendToMaster[c]) {
      const directDelay = tapePbLat + params.mainBusAndMasterDelaySamples;
      if (directDelay > maxPlaybackDelay) {
        maxPlaybackDelay = directDelay;
      }
    }

    const ch = params.mm30Channels[c];
    if (!ch || ch.mute || ch.inputSource === 'off') continue;

    const viaMain = ch.fader > 0.001;
    const viaPreFaderSend = Boolean(params.hasChPreFaderSendToMaster[c]);
    if (!viaMain && !viaPreFaderSend) continue;

    const chLat = viaMain
      ? (params.channelInsertAll[c] ?? 0)
      : (params.chPreFaderSendLatency?.[c] ?? params.channelInsertUpToPreFader[c] ?? 0);

    if (ch.inputSource === 'mic-line') {
      const total = chLat + params.mainBusAndMasterDelaySamples;
      if (total > maxInputDelay) {
        maxInputDelay = total;
      }
    } else if (ch.inputSource === 'tape' && tapeTrackValid) {
      const total = tapePbLat + chLat + params.mainBusAndMasterDelaySamples;
      if (total > maxPlaybackDelay) {
        maxPlaybackDelay = total;
      }
    }
  }

  return {
    activeMonitorPlaybackDelaySamples: maxPlaybackDelay,
    activeMonitorInputChannelDelaySamples: maxInputDelay,
  };
}

export interface YamahaMt44CreativeDspHooks extends Mm30CreativeDspHooks {
  /** Inicializa la trama de muestra única en UniversalRoutingEngine. */
  beginSampleFrame?: () => void;
  /** Aplica carriles dinámicos universales (FX, retornos, buses, envíos A/B, master insert). */
  applyDynamicAutomation?: (evaluator: AutomationCurveEvaluator) => void;
  /** Indica si una pista de grabación (1..4) recibe subgrupo o bus asignado desde UniversalRoutingEngine. */
  isTrackFedByRecordBus?: (trackNumber: number) => boolean;
  /** Lee la contribución acumulada para la pista de grabación (1..4) en la muestra actual. */
  getTrackRecordBusContribution?: (trackNumber: number) => number;
  /** Indica si UniversalRoutingEngine tiene colas/PDC activas pendientes de decaimiento. */
  hasPendingActivity?: () => boolean;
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

export interface YamahaMt44SystemBlockInput {
  micLineIn: readonly [
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
  ];
  auxInL?: Float32Array | null;
  auxInR?: Float32Array | null;
  accessory?: Pb44AccessoryProcessor;
  creativeHooks?: YamahaMt44CreativeDspHooks;
}

export interface YamahaMt44SystemDspOutput {
  stereoOutL: Float32Array;
  stereoOutR: Float32Array;
  preMasterOutL: Float32Array;
  preMasterOutR: Float32Array;
  lineOutL: Float32Array;
  lineOutR: Float32Array;
  channelInputTap: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  channelInputOverload: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  mt44LineOut: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  mm30PhonesL: Float32Array;
  mm30PhonesR: Float32Array;
  mt44PhonesL: Float32Array;
  mt44PhonesR: Float32Array;
  trackArmedActive: Uint8Array;
  trackRecordingNow: Uint8Array;
}

export interface YamahaMt44SystemBlockOutput extends YamahaMt44SystemDspOutput {
  mt44Snapshot: Mt44RecorderSnapshot;
}

/**
 * Conjunto completo **Yamaha Producer Series MT44 System (1983)**.
 *
 * Mantiene los tres equipos electrónicos como componentes estrictamente diferenciados
 * e interconectados a través de las rutas físicas reales del patchbay pasivo PB44:
 *   `MM30` (mezclador 4ch + BBD + EQ 7 bandas)
 *     <--> `PB44` (patchbay pasivo: normalización, selectores TAPE OUT/L/R, Accessory Terminals)
 *     <--> `MT44` (grabador de cassette 4 pistas CM270A + Dolby B/C + CrO2 70 µs)
 */
export class YamahaMt44System {
  public readonly sampleRate: number;
  public readonly mt44: Mt44RecorderUnit;
  public readonly mm30: Mm30MixerUnit;
  public readonly pb44: Pb44PatchbayUnit;

  // Registro de realimentación de 1 muestra para lazos de mezcla/bounce (MT44 -> PB44 -> MM30 -> PB44 -> MT44)
  private readonly prevMt44LineOut: [number, number, number, number] = [0, 0, 0, 0];

  // Estructuras scratch preasignadas (cero asignaciones por muestra o bloque)
  private readonly micScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly replayTapeInScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly recLineInScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly mm30InputScratch: Mm30ProcessSampleInput = {
    micLineIn: this.micScratch,
    tapeIn: this.replayTapeInScratch,
    auxInL: 0,
    auxInR: 0,
  };
  private readonly mt44FrameOutScratch: Mt44SampleFrameOut = {
    line0: 0,
    line1: 0,
    line2: 0,
    line3: 0,
    phonesL: 0,
    phonesR: 0,
  };

  // Buffers de bloque preasignados y sus vistas .subarray(0, frameCount)
  private blockCap = 0;
  private lastOutputFrameCount = -1;
  private stereoOutLBacking = new Float32Array(0);
  private stereoOutRBacking = new Float32Array(0);
  private preMasterOutLBacking = new Float32Array(0);
  private preMasterOutRBacking = new Float32Array(0);
  private lineOutLBacking = new Float32Array(0);
  private lineOutRBacking = new Float32Array(0);
  private mm30PhonesLBacking = new Float32Array(0);
  private mm30PhonesRBacking = new Float32Array(0);
  private mt44PhonesLBacking = new Float32Array(0);
  private mt44PhonesRBacking = new Float32Array(0);
  private readonly channelInputTapBacking: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
  ];
  private readonly channelInputOverloadBacking: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
  ];
  private readonly mt44LineOutBacking: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
  ];
  private readonly channelInputTapViews: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    this.channelInputTapBacking[0],
    this.channelInputTapBacking[1],
    this.channelInputTapBacking[2],
    this.channelInputTapBacking[3],
  ];
  private readonly channelInputOverloadViews: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    this.channelInputOverloadBacking[0],
    this.channelInputOverloadBacking[1],
    this.channelInputOverloadBacking[2],
    this.channelInputOverloadBacking[3],
  ];
  private readonly mt44LineOutViews: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    this.mt44LineOutBacking[0],
    this.mt44LineOutBacking[1],
    this.mt44LineOutBacking[2],
    this.mt44LineOutBacking[3],
  ];
  private readonly trackArmedActiveScratch = new Uint8Array(4);
  private readonly trackRecordingNowScratch = new Uint8Array(4);
  private readonly dspOutScratch: YamahaMt44SystemDspOutput;
  private automationEvaluator: AutomationCurveEvaluator | null = null;
  private silentDecayFrames = 0;
  private lastBlockIdleFastPath = false;

  // Buffers scratch preasignados para cálculo de latencia sin asignaciones
  private readonly monTrackModesScratch: [
    Mt44TrackMode,
    Mt44TrackMode,
    Mt44TrackMode,
    Mt44TrackMode,
  ] = ['play', 'play', 'play', 'play'];
  private readonly monCordIdxScratch = new Int8Array([-1, -1, -1, -1]);
  private readonly monMm30ChScratch: [
    YamahaMt44MonitorChannelState,
    YamahaMt44MonitorChannelState,
    YamahaMt44MonitorChannelState,
    YamahaMt44MonitorChannelState,
  ] = [
    { inputSource: 'tape', fader: 0.75, mute: false },
    { inputSource: 'tape', fader: 0.75, mute: false },
    { inputSource: 'tape', fader: 0.75, mute: false },
    { inputSource: 'tape', fader: 0.75, mute: false },
  ];
  private readonly monTapePbLatScratch = [0, 0, 0, 0];
  private readonly monChPreFaderLatScratch = [0, 0, 0, 0];
  private readonly monChPreFaderSendLatScratch = [0, 0, 0, 0];
  private readonly monChAllLatScratch = [0, 0, 0, 0];
  private readonly monTapeSendScratch = [false, false, false, false];
  private readonly monChPreSendScratch = [false, false, false, false];
  private readonly monParamsScratch: YamahaMt44MonitorDelayParams = {
    monitoringMode: 'remix',
    hostPhonesLevel: 0.7,
    mm30PhonesLevel: 0.7,
    mm30MasterFader: 0.75,
    hasReflectiveFoil: true,
    mt44TrackModes: ['play', 'play', 'play', 'play'],
    pb44ReplayCordSourceIdx: [-1, -1, -1, -1],
    mm30Channels: [],
    tapePlaybackInsertLatency: [0, 0, 0, 0],
    channelInsertUpToPreFader: [0, 0, 0, 0],
    chPreFaderSendLatency: [0, 0, 0, 0],
    channelInsertAll: [0, 0, 0, 0],
    hasTapeDirectSendToMaster: [false, false, false, false],
    hasChPreFaderSendToMaster: [false, false, false, false],
    mainBusAndMasterDelaySamples: 0,
  };

  constructor(options?: {
    sampleRate?: number;
    lengthCode?: CassetteLengthCode;
    hasReflectiveFoil?: boolean;
    tapeMedium?: SparseTapeMedium;
  }) {
    this.sampleRate = options?.sampleRate ?? PROJECT_SAMPLE_RATE;
    this.mt44 = new Mt44RecorderUnit({
      sampleRate: this.sampleRate,
      lengthCode: options?.lengthCode ?? 'C-60',
      hasReflectiveFoil: options?.hasReflectiveFoil ?? true,
      tapeMedium: options?.tapeMedium,
    });
    this.mm30 = new Mm30MixerUnit(this.sampleRate);
    this.pb44 = new Pb44PatchbayUnit();

    this.dspOutScratch = {
      stereoOutL: this.stereoOutLBacking,
      stereoOutR: this.stereoOutRBacking,
      preMasterOutL: this.preMasterOutLBacking,
      preMasterOutR: this.preMasterOutRBacking,
      lineOutL: this.lineOutLBacking,
      lineOutR: this.lineOutRBacking,
      channelInputTap: this.channelInputTapViews,
      channelInputOverload: this.channelInputOverloadViews,
      mt44LineOut: this.mt44LineOutViews,
      mm30PhonesL: this.mm30PhonesLBacking,
      mm30PhonesR: this.mm30PhonesRBacking,
      mt44PhonesL: this.mt44PhonesLBacking,
      mt44PhonesR: this.mt44PhonesRBacking,
      trackArmedActive: this.trackArmedActiveScratch,
      trackRecordingNow: this.trackRecordingNowScratch,
    };
    this.ensureBlockCapacity(2048);
  }

  private ensureBlockCapacity(frameCount: number): void {
    if (frameCount <= this.blockCap) return;
    this.blockCap = Math.max(frameCount, this.blockCap > 0 ? this.blockCap * 2 : 2048);
    this.stereoOutLBacking = new Float32Array(this.blockCap);
    this.stereoOutRBacking = new Float32Array(this.blockCap);
    this.preMasterOutLBacking = new Float32Array(this.blockCap);
    this.preMasterOutRBacking = new Float32Array(this.blockCap);
    this.lineOutLBacking = new Float32Array(this.blockCap);
    this.lineOutRBacking = new Float32Array(this.blockCap);
    this.mm30PhonesLBacking = new Float32Array(this.blockCap);
    this.mm30PhonesRBacking = new Float32Array(this.blockCap);
    this.mt44PhonesLBacking = new Float32Array(this.blockCap);
    this.mt44PhonesRBacking = new Float32Array(this.blockCap);
    for (let i = 0; i < 4; i++) {
      this.channelInputTapBacking[i] = new Float32Array(this.blockCap);
      this.channelInputOverloadBacking[i] = new Uint8Array(this.blockCap);
      this.mt44LineOutBacking[i] = new Float32Array(this.blockCap);
    }
    this.lastOutputFrameCount = -1;
  }

  public setHeadCoupler(coupler: PhysicalTapeHeadCoupler | null): void {
    this.mt44.setHeadCoupler(coupler);
    this.silentDecayFrames = 0;
  }

  public setPrimaryWriteProtected(protectedFlag: boolean): void {
    this.mt44.setPrimaryWriteProtected(protectedFlag);
    this.silentDecayFrames = 0;
  }

  public setAutomationEvaluator(evaluator: AutomationCurveEvaluator | null): void {
    this.automationEvaluator = evaluator;
    this.silentDecayFrames = 0;
  }

  public setCassetteProfile(
    formulationId: TapeFormulationId,
    machineBias = 0.5,
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    calibrationTrimDb = 0
  ): void {
    this.mt44.setCassetteProfile(
      formulationId,
      machineBias,
      coercivityRetention,
      defects,
      calibrationTrimDb
    );
    this.silentDecayFrames = 0;
  }

  public setRecordCompensationSamples(samples: number): void {
    this.mt44.setRecordCompensationSamples(samples);
  }

  public reset(): void {
    this.mm30.reset();
    this.prevMt44LineOut.fill(0);
    this.silentDecayFrames = 0;
    this.lastBlockIdleFastPath = false;
  }

  public wasIdleFastPath(): boolean {
    return this.lastBlockIdleFastPath;
  }

  public getActiveMonitorDelayBreakdown(
    routing: UniversalRoutingEngine,
    mainBusAndMasterDelaySamples: number,
    monitoringMode: MonitoringMode,
    hostPhonesLevel: number
  ): YamahaMt44MonitorDelayBreakdown {
    for (let i = 0; i < 4; i++) {
      this.monTrackModesScratch[i] = this.mt44.isTrackModeRecFast(i as Mt44TrackIndex)
        ? 'rec'
        : 'play';
      this.monCordIdxScratch[i] = this.pb44.getReplayCordSourceIndex(i);
      const mmCh = this.mm30.getChannelStateFast(i);
      const dst = this.monMm30ChScratch[i];
      if (mmCh) {
        dst.inputSource = mmCh.inputSource;
        dst.fader = mmCh.fader;
        dst.mute = mmCh.mute;
      } else {
        dst.inputSource = 'off';
        dst.fader = 0;
        dst.mute = true;
      }
      this.monTapePbLatScratch[i] = routing.getTapePlaybackInsertLatencySamples(i + 1);
      this.monChPreFaderLatScratch[i] = routing.getChannelInsertLatencySamples(i + 1, 'pre-fader');
      this.monChPreFaderSendLatScratch[i] = routing.getChannelPreFaderSendLatencySamples(i + 1);
      this.monChAllLatScratch[i] = routing.getChannelInsertLatencySamples(i + 1, 'all');
      this.monTapeSendScratch[i] = routing.hasActiveSourceSendToMaster(
        SOURCE_IDX_TAPE_BASE + i,
        true
      );
      this.monChPreSendScratch[i] = routing.hasActiveSourceSendToMaster(
        SOURCE_IDX_CH_BASE + i,
        false
      );
    }

    const p = this.monParamsScratch;
    p.monitoringMode = monitoringMode;
    p.hostPhonesLevel = hostPhonesLevel;
    p.mm30PhonesLevel = this.mm30.getPhonesLevel();
    p.mm30MasterFader = this.mm30.getMasterFader();
    p.hasReflectiveFoil = this.mt44.isTrackActiveInCurrentFormat(2);
    p.mt44TrackModes = this.monTrackModesScratch;
    p.pb44ReplayCordSourceIdx = this.monCordIdxScratch as unknown as readonly number[];
    p.mm30Channels = this.monMm30ChScratch;
    p.tapePlaybackInsertLatency = this.monTapePbLatScratch;
    p.channelInsertUpToPreFader = this.monChPreFaderLatScratch;
    p.chPreFaderSendLatency = this.monChPreFaderSendLatScratch;
    p.channelInsertAll = this.monChAllLatScratch;
    p.hasTapeDirectSendToMaster = this.monTapeSendScratch;
    p.hasChPreFaderSendToMaster = this.monChPreSendScratch;
    p.mainBusAndMasterDelaySamples = mainBusAndMasterDelaySamples;

    return computeYamahaMt44MonitorDelayBreakdown(p);
  }

  public getActivePlaybackMonitorDelaySamples(
    routing: UniversalRoutingEngine,
    mainBusAndMasterDelaySamples: number,
    monitoringMode: MonitoringMode,
    hostPhonesLevel: number
  ): number {
    return this.getActiveMonitorDelayBreakdown(
      routing,
      mainBusAndMasterDelaySamples,
      monitoringMode,
      hostPhonesLevel
    ).activeMonitorPlaybackDelaySamples;
  }

  /**
   * Ejecuta un bloque completo MM30 <-> PB44 <-> MT44 sin asignaciones de memoria
   * (sin snapshots de telemetría por muestra ni por bloque).
   */
  public processBlockDsp(
    input: YamahaMt44SystemBlockInput,
    frameCount: number
  ): YamahaMt44SystemDspOutput {
    this.ensureBlockCapacity(frameCount);

    const stereoOutL = this.stereoOutLBacking;
    const stereoOutR = this.stereoOutRBacking;
    const preMasterOutL = this.preMasterOutLBacking;
    const preMasterOutR = this.preMasterOutRBacking;
    const lineOutL = this.lineOutLBacking;
    const lineOutR = this.lineOutRBacking;
    const tap0 = this.channelInputTapBacking[0];
    const tap1 = this.channelInputTapBacking[1];
    const tap2 = this.channelInputTapBacking[2];
    const tap3 = this.channelInputTapBacking[3];
    const ov0 = this.channelInputOverloadBacking[0];
    const ov1 = this.channelInputOverloadBacking[1];
    const ov2 = this.channelInputOverloadBacking[2];
    const ov3 = this.channelInputOverloadBacking[3];
    const mm30PhonesL = this.mm30PhonesLBacking;
    const mm30PhonesR = this.mm30PhonesRBacking;
    const mt44PhonesL = this.mt44PhonesLBacking;
    const mt44PhonesR = this.mt44PhonesRBacking;
    const mtOut0 = this.mt44LineOutBacking[0];
    const mtOut1 = this.mt44LineOutBacking[1];
    const mtOut2 = this.mt44LineOutBacking[2];
    const mtOut3 = this.mt44LineOutBacking[3];

    const micIn0 = input.micLineIn[0];
    const micIn1 = input.micLineIn[1];
    const micIn2 = input.micLineIn[2];
    const micIn3 = input.micLineIn[3];
    const micLen0 = micIn0 ? micIn0.length : 0;
    const micLen1 = micIn1 ? micIn1.length : 0;
    const micLen2 = micIn2 ? micIn2.length : 0;
    const micLen3 = micIn3 ? micIn3.length : 0;
    const auxInLBuf = input.auxInL ?? null;
    const auxInRBuf = input.auxInR ?? null;
    const auxLenL = auxInLBuf ? auxInLBuf.length : 0;
    const auxLenR = auxInRBuf ? auxInRBuf.length : 0;

    const micScratch = this.micScratch;
    const replayTapeIn = this.replayTapeInScratch;
    const recLineIn = this.recLineInScratch;
    const mm30Input = this.mm30InputScratch;
    const mtOutFrame = this.mt44FrameOutScratch;
    const hooks = input.creativeHooks;
    const accessory = input.accessory;
    const printChInserts = hooks?.shouldPrintChannelInsertsToRecord
      ? hooks.shouldPrintChannelInsertsToRecord()
      : true;

    const hasExtSignal =
      !isAudioBufferSilent(micIn0, frameCount) ||
      !isAudioBufferSilent(micIn1, frameCount) ||
      !isAudioBufferSilent(micIn2, frameCount) ||
      !isAudioBufferSilent(micIn3, frameCount) ||
      !isAudioBufferSilent(auxInLBuf, frameCount) ||
      !isAudioBufferSilent(auxInRBuf, frameCount);
    const prevLoopSilent =
      Math.abs(this.prevMt44LineOut[0]) <= 1e-12 &&
      Math.abs(this.prevMt44LineOut[1]) <= 1e-12 &&
      Math.abs(this.prevMt44LineOut[2]) <= 1e-12 &&
      Math.abs(this.prevMt44LineOut[3]) <= 1e-12;
    const idleEligible =
      frameCount > 0 &&
      !hasExtSignal &&
      prevLoopSilent &&
      !this.automationEvaluator?.hasActiveLanes() &&
      !(hooks?.hasPendingActivity?.()) &&
      this.mt44.isSettled() &&
      this.mm30.isSettled();

    if (idleEligible && this.silentDecayFrames >= 512) {
      stereoOutL.fill(0, 0, frameCount);
      stereoOutR.fill(0, 0, frameCount);
      preMasterOutL.fill(0, 0, frameCount);
      preMasterOutR.fill(0, 0, frameCount);
      lineOutL.fill(0, 0, frameCount);
      lineOutR.fill(0, 0, frameCount);
      mm30PhonesL.fill(0, 0, frameCount);
      mm30PhonesR.fill(0, 0, frameCount);
      mt44PhonesL.fill(0, 0, frameCount);
      mt44PhonesR.fill(0, 0, frameCount);
      tap0.fill(0, 0, frameCount);
      tap1.fill(0, 0, frameCount);
      tap2.fill(0, 0, frameCount);
      tap3.fill(0, 0, frameCount);
      ov0.fill(0, 0, frameCount);
      ov1.fill(0, 0, frameCount);
      ov2.fill(0, 0, frameCount);
      ov3.fill(0, 0, frameCount);
      mtOut0.fill(0, 0, frameCount);
      mtOut1.fill(0, 0, frameCount);
      mtOut2.fill(0, 0, frameCount);
      mtOut3.fill(0, 0, frameCount);
      this.prevMt44LineOut.fill(0);

      for (let t = 0; t < 4; t++) {
        const idx = t as Mt44TrackIndex;
        const activeInFmt = this.mt44.isTrackActiveInCurrentFormat(idx);
        const isModeRec = this.mt44.isTrackModeRecFast(idx);
        this.trackArmedActiveScratch[t] = activeInFmt && isModeRec ? 1 : 0;
        this.trackRecordingNowScratch[t] = this.mt44.isTrackRecordingNowFast(idx) ? 1 : 0;
      }

      const out = this.dspOutScratch;
      if (frameCount !== this.lastOutputFrameCount) {
        this.lastOutputFrameCount = frameCount;
        this.channelInputTapViews[0] = tap0.subarray(0, frameCount);
        this.channelInputTapViews[1] = tap1.subarray(0, frameCount);
        this.channelInputTapViews[2] = tap2.subarray(0, frameCount);
        this.channelInputTapViews[3] = tap3.subarray(0, frameCount);
        this.channelInputOverloadViews[0] = ov0.subarray(0, frameCount);
        this.channelInputOverloadViews[1] = ov1.subarray(0, frameCount);
        this.channelInputOverloadViews[2] = ov2.subarray(0, frameCount);
        this.channelInputOverloadViews[3] = ov3.subarray(0, frameCount);
        this.mt44LineOutViews[0] = mtOut0.subarray(0, frameCount);
        this.mt44LineOutViews[1] = mtOut1.subarray(0, frameCount);
        this.mt44LineOutViews[2] = mtOut2.subarray(0, frameCount);
        this.mt44LineOutViews[3] = mtOut3.subarray(0, frameCount);

        out.stereoOutL = stereoOutL.subarray(0, frameCount);
        out.stereoOutR = stereoOutR.subarray(0, frameCount);
        out.preMasterOutL = preMasterOutL.subarray(0, frameCount);
        out.preMasterOutR = preMasterOutR.subarray(0, frameCount);
        out.lineOutL = lineOutL.subarray(0, frameCount);
        out.lineOutR = lineOutR.subarray(0, frameCount);
        out.mm30PhonesL = mm30PhonesL.subarray(0, frameCount);
        out.mm30PhonesR = mm30PhonesR.subarray(0, frameCount);
        out.mt44PhonesL = mt44PhonesL.subarray(0, frameCount);
        out.mt44PhonesR = mt44PhonesR.subarray(0, frameCount);
      }
      this.lastBlockIdleFastPath = true;
      return out;
    }

    let anyNonSilentOut = false;

    for (let n = 0; n < frameCount; n++) {
      hooks?.beginSampleFrame?.();

      micScratch[0] = micIn0 && n < micLen0 ? micIn0[n] : 0;
      micScratch[1] = micIn1 && n < micLen1 ? micIn1[n] : 0;
      micScratch[2] = micIn2 && n < micLen2 ? micIn2[n] : 0;
      micScratch[3] = micIn3 && n < micLen3 ? micIn3[n] : 0;
      mm30Input.auxInL = auxInLBuf && n < auxLenL ? auxInLBuf[n] : 0;
      mm30Input.auxInR = auxInRBuf && n < auxLenR ? auxInRBuf[n] : 0;

      // 1. Ruta Replay del PB44 alimenta MM30 TAPE IN 1–4 desde las salidas MT44 del paso previo
      this.pb44.routeReplaySample(this.prevMt44LineOut, replayTapeIn, accessory);

      // Emitir retornos de cinta tape-1..4 para envíos universales antes de procesar el mezclador
      if (hooks?.emitSourceSignal) {
        for (let t = 0; t < 4; t++) {
          const tSig = replayTapeIn[t];
          hooks.emitSourceSignal(t, tSig, tSig, 'mono');
        }
      }

      const evaluator = this.automationEvaluator;
      if (evaluator && (n & 15) === 0 && evaluator.hasActiveLanes()) {
        evaluator.evaluateAtPosition(this.mt44.transport.getPositionMeters());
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
            this.mm30.setAutomationScalars(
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
          this.mm30.setMasterFader(vals[96], false);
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
              this.mm30.setAutomationExtendedChannelScalar(dArg0[d], dArg1[d], dVals[d]);
            } else if (kind === 4) {
              // DYN_KIND_MASTER_EXT
              const code = dArg0[d];
              const v = dVals[d];
              if (code === 3) {
                this.mm30.setAuxInLevel(v, false);
              } else if (code === 4) {
                this.mm30.setAutomationGraphicEq(v >= 0.5);
              } else if (code === 5) {
                this.mm30.setAutomationGraphicEq(undefined, dArg1[d], v);
              } else if (code === 6 || code === 8 || code === 10 || code === 11) {
                this.mm30.setAutomationEchoScalar(code, v);
              } else if (code === 12) {
                this.mm30.setPhonesLevel(v, false);
              }
            }
          }
          hooks?.applyDynamicAutomation?.(evaluator);
        }
      }

      // 2. Procesar mezclador MM30 (MIC/LINE + TAPE IN + AUX IN + BBD + EQ 7 bandas + retornos + Master Fader)
      const mmOut = this.mm30.processSample(mm30Input, hooks);

      tap0[n] = mmOut.channelInputTap[0];
      tap1[n] = mmOut.channelInputTap[1];
      tap2[n] = mmOut.channelInputTap[2];
      tap3[n] = mmOut.channelInputTap[3];
      ov0[n] = mmOut.channelInputOverload[0] ? 1 : 0;
      ov1[n] = mmOut.channelInputOverload[1] ? 1 : 0;
      ov2[n] = mmOut.channelInputOverload[2] ? 1 : 0;
      ov3[n] = mmOut.channelInputOverload[3] ? 1 : 0;

      // 3. Ruta Recording del PB44 (respetando printChannelInsertsToRecord) + buses de grabación universales -> MT44 LINE IN
      this.pb44.routeRecordingSample(
        printChInserts ? mmOut.tapeOut : mmOut.cleanTapeOut,
        printChInserts ? mmOut.lineOutL : mmOut.cleanLineOutL,
        printChInserts ? mmOut.lineOutR : mmOut.cleanLineOutR,
        this.prevMt44LineOut,
        recLineIn,
        accessory
      );

      if (hooks?.isTrackFedByRecordBus && hooks?.getTrackRecordBusContribution) {
        for (let t = 0; t < 4; t++) {
          if (hooks.isTrackFedByRecordBus(t + 1)) {
            recLineIn[t] += hooks.getTrackRecordBusContribution(t + 1);
          }
        }
      }

      // 4. Procesar grabador de 4 pistas MT44 (cero asignaciones por muestra)
      this.mt44.processSampleFrame(
        recLineIn[0],
        recLineIn[1],
        recLineIn[2],
        recLineIn[3],
        mtOutFrame
      );

      this.prevMt44LineOut[0] = mtOutFrame.line0;
      this.prevMt44LineOut[1] = mtOutFrame.line1;
      this.prevMt44LineOut[2] = mtOutFrame.line2;
      this.prevMt44LineOut[3] = mtOutFrame.line3;
      mtOut0[n] = mtOutFrame.line0;
      mtOut1[n] = mtOutFrame.line1;
      mtOut2[n] = mtOutFrame.line2;
      mtOut3[n] = mtOutFrame.line3;

      stereoOutL[n] = mmOut.stereoOutL;
      stereoOutR[n] = mmOut.stereoOutR;
      preMasterOutL[n] = mmOut.preMasterL;
      preMasterOutR[n] = mmOut.preMasterR;
      lineOutL[n] = mmOut.lineOutL;
      lineOutR[n] = mmOut.lineOutR;
      mm30PhonesL[n] = mmOut.phonesL;
      mm30PhonesR[n] = mmOut.phonesR;
      mt44PhonesL[n] = mtOutFrame.phonesL;
      mt44PhonesR[n] = mtOutFrame.phonesR;
      if (
        !anyNonSilentOut &&
        (Math.abs(mmOut.stereoOutL) > 1e-12 ||
          Math.abs(mmOut.stereoOutR) > 1e-12 ||
          Math.abs(mmOut.lineOutL) > 1e-12 ||
          Math.abs(mmOut.lineOutR) > 1e-12 ||
          Math.abs(mmOut.phonesL) > 1e-12 ||
          Math.abs(mmOut.phonesR) > 1e-12 ||
          Math.abs(mtOutFrame.phonesL) > 1e-12 ||
          Math.abs(mtOutFrame.phonesR) > 1e-12 ||
          Math.abs(mtOutFrame.line0) > 1e-12 ||
          Math.abs(mtOutFrame.line1) > 1e-12 ||
          Math.abs(mtOutFrame.line2) > 1e-12 ||
          Math.abs(mtOutFrame.line3) > 1e-12)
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

    for (let t = 0; t < 4; t++) {
      const idx = t as Mt44TrackIndex;
      const activeInFmt = this.mt44.isTrackActiveInCurrentFormat(idx);
      const isModeRec = this.mt44.isTrackModeRecFast(idx);
      this.trackArmedActiveScratch[t] = activeInFmt && isModeRec ? 1 : 0;
      this.trackRecordingNowScratch[t] = this.mt44.isTrackRecordingNowFast(idx) ? 1 : 0;
    }

    const out = this.dspOutScratch;
    if (frameCount !== this.lastOutputFrameCount) {
      this.lastOutputFrameCount = frameCount;
      this.channelInputTapViews[0] = tap0.subarray(0, frameCount);
      this.channelInputTapViews[1] = tap1.subarray(0, frameCount);
      this.channelInputTapViews[2] = tap2.subarray(0, frameCount);
      this.channelInputTapViews[3] = tap3.subarray(0, frameCount);
      this.channelInputOverloadViews[0] = ov0.subarray(0, frameCount);
      this.channelInputOverloadViews[1] = ov1.subarray(0, frameCount);
      this.channelInputOverloadViews[2] = ov2.subarray(0, frameCount);
      this.channelInputOverloadViews[3] = ov3.subarray(0, frameCount);
      this.mt44LineOutViews[0] = mtOut0.subarray(0, frameCount);
      this.mt44LineOutViews[1] = mtOut1.subarray(0, frameCount);
      this.mt44LineOutViews[2] = mtOut2.subarray(0, frameCount);
      this.mt44LineOutViews[3] = mtOut3.subarray(0, frameCount);

      out.stereoOutL = stereoOutL.subarray(0, frameCount);
      out.stereoOutR = stereoOutR.subarray(0, frameCount);
      out.preMasterOutL = preMasterOutL.subarray(0, frameCount);
      out.preMasterOutR = preMasterOutR.subarray(0, frameCount);
      out.lineOutL = lineOutL.subarray(0, frameCount);
      out.lineOutR = lineOutR.subarray(0, frameCount);
      out.mm30PhonesL = mm30PhonesL.subarray(0, frameCount);
      out.mm30PhonesR = mm30PhonesR.subarray(0, frameCount);
      out.mt44PhonesL = mt44PhonesL.subarray(0, frameCount);
      out.mt44PhonesR = mt44PhonesR.subarray(0, frameCount);
    }
    return out;
  }

  /**
   * Procesa un bloque completo de N muestras conectando MM30 <-> PB44 <-> MT44 muestra a muestra,
   * permitiendo tanto grabación directa (`TAPE OUT -> MT44`) como submezcla y bounce real
   * (`MT44 pistas 1–3 -> PB44 Replay -> MM30 -> LINE OUT L/R -> PB44 -> MT44 pista 4`).
   */
  public processBlock(
    input: YamahaMt44SystemBlockInput,
    frameCount: number
  ): YamahaMt44SystemBlockOutput {
    const dsp = this.processBlockDsp(input, frameCount);
    return {
      ...dsp,
      mt44Snapshot: this.mt44.getSnapshot(),
    };
  }

  public exportSessionExtension(): YamahaMt44SystemSessionExtension {
    return {
      schemaVersion: 1,
      mt44: this.mt44.exportSessionState(),
      mm30: this.mm30.exportSessionState() as unknown as Record<string, unknown>,
      pb44: this.pb44.exportSessionState() as unknown as Record<string, unknown>,
    };
  }

  public restoreSessionExtension(ext: YamahaMt44SystemSessionExtension): void {
    this.mt44.restoreSessionState(ext.mt44 as Mt44RecorderSessionState);
    this.mm30.restoreSessionState(
      (ext.mm30 as unknown as Mm30SessionState | undefined) ?? createDefaultMm30SessionState()
    );
    this.pb44.restoreSessionState(
      (ext.pb44 as unknown as Pb44SessionState | undefined) ?? createDefaultPb44SessionState()
    );
    this.silentDecayFrames = 0;
  }

  public applyLiveSessionExtension(ext: YamahaMt44SystemSessionExtension): void {
    this.mt44.applyLiveSessionState(ext.mt44 as Mt44RecorderSessionState);
    this.mm30.restoreSessionState(
      (ext.mm30 as unknown as Mm30SessionState | undefined) ?? createDefaultMm30SessionState()
    );
    this.pb44.restoreSessionState(
      (ext.pb44 as unknown as Pb44SessionState | undefined) ?? createDefaultPb44SessionState()
    );
    this.silentDecayFrames = 0;
  }
}
