import type { Mt44TrackNumber } from './YamahaMt44Types';

/**
 * Selector físico de entrada por pista en el patchbay pasivo Yamaha PB44 (1983):
 * - 'tape-out': conecta directamente MM30 TAPE OUT (1–4) -> MT44 LINE IN (1–4).
 * - 'bus-l': envía MM30 LINE OUT L hacia la pista seleccionada del MT44 (submezcla / bounce).
 * - 'bus-r': envía MM30 LINE OUT R hacia la pista seleccionada del MT44 (submezcla / bounce).
 */
export type Pb44MixerOutSelect = 'tape-out' | 'bus-l' | 'bus-r';

export type Pb44SourceJackId =
  | 'mm30-tape-out-1'
  | 'mm30-tape-out-2'
  | 'mm30-tape-out-3'
  | 'mm30-tape-out-4'
  | 'mm30-line-out-l'
  | 'mm30-line-out-r'
  | 'mt44-line-out-1'
  | 'mt44-line-out-2'
  | 'mt44-line-out-3'
  | 'mt44-line-out-4';

export type Pb44DestJackId =
  | 'mt44-line-in-1'
  | 'mt44-line-in-2'
  | 'mt44-line-in-3'
  | 'mt44-line-in-4'
  | 'mm30-tape-in-1'
  | 'mm30-tape-in-2'
  | 'mm30-tape-in-3'
  | 'mm30-tape-in-4';

export interface Pb44PatchCord {
  id: string;
  from: Pb44SourceJackId;
  to: Pb44DestJackId;
}

export interface Pb44SessionState {
  /** Selectores MIXER OUT por pista (1–4): TAPE OUT / L / R. */
  mixerOutSelectors: [
    Pb44MixerOutSelect,
    Pb44MixerOutSelect,
    Pb44MixerOutSelect,
    Pb44MixerOutSelect,
  ];
  /** Estado de activación de los 4 lazos de inserción Recording System Accessory (1–4). */
  recAccessoryPatched: [boolean, boolean, boolean, boolean];
  /** Estado de activación de los 4 lazos de inserción Replay System Accessory (1–4). */
  replayAccessoryPatched: [boolean, boolean, boolean, boolean];
  /** Cables físicos de parcheo manual insertados en el panel frontal del PB44. */
  patchCords: Pb44PatchCord[];
}

export interface Pb44AccessoryProcessor {
  /** Procesa una muestra enviada a un Recording System Accessory Terminal (track 1..4). */
  processRecordingAccessory?: (trackIndex: number, sample: number) => number;
  /** Procesa una muestra enviada a un Replay System Accessory Terminal (track 1..4). */
  processReplayAccessory?: (trackIndex: number, sample: number) => number;
  /** Indica si existe un insert externo activo en ch-X:pre-record-bus (UniversalRoutingEngine). */
  hasExternalRecordingInsert?: (trackIndex: number) => boolean;
  /** Indica si existe un insert externo activo en tape-X:tape-playback (UniversalRoutingEngine). */
  hasExternalReplayInsert?: (trackIndex: number) => boolean;
}

export interface Pb44SignalFrameInput {
  mm30TapeOut: readonly [number, number, number, number];
  mm30LineOutL: number;
  mm30LineOutR: number;
  mt44LineOut: readonly [number, number, number, number];
}

export interface Pb44SignalFrameOutput {
  mt44LineIn: [number, number, number, number];
  mm30TapeIn: [number, number, number, number];
}

export function createDefaultPb44SessionState(): Pb44SessionState {
  return {
    mixerOutSelectors: ['tape-out', 'tape-out', 'tape-out', 'tape-out'],
    recAccessoryPatched: [false, false, false, false],
    replayAccessoryPatched: [false, false, false, false],
    patchCords: [],
  };
}

const PB44_SOURCE_TO_IDX: Record<Pb44SourceJackId, number> = {
  'mm30-tape-out-1': 0,
  'mm30-tape-out-2': 1,
  'mm30-tape-out-3': 2,
  'mm30-tape-out-4': 3,
  'mm30-line-out-l': 4,
  'mm30-line-out-r': 5,
  'mt44-line-out-1': 6,
  'mt44-line-out-2': 7,
  'mt44-line-out-3': 8,
  'mt44-line-out-4': 9,
};

const PB44_REC_DEST_TO_IDX: Partial<Record<Pb44DestJackId, number>> = {
  'mt44-line-in-1': 0,
  'mt44-line-in-2': 1,
  'mt44-line-in-3': 2,
  'mt44-line-in-4': 3,
};

const PB44_REPLAY_DEST_TO_IDX: Partial<Record<Pb44DestJackId, number>> = {
  'mm30-tape-in-1': 0,
  'mm30-tape-in-2': 1,
  'mm30-tape-in-3': 2,
  'mm30-tape-in-4': 3,
};

/**
 * Patchbay pasivo **Yamaha PB44 (1983)** — Etapa 5.
 *
 * Reconstrucción eléctrica pasiva (ganancia estrictamente unitaria, cero amplificación activa
 * y cero coloración):
 * - Interconexión normalizada entre MM30 (`TAPE OUT 1–4`, `LINE OUT L/R`) y MT44
 *   (`LINE IN 1–4`, `LINE OUT 1–4`).
 * - 4 selectores independientes `MIXER OUT` (`TAPE OUT / L / R`) por pista de grabación.
 * - 4 terminales **Recording System Accessory** (inserción normalizada pre-MT44 LINE IN).
 * - 4 terminales **Replay System Accessory** (inserción normalizada post-MT44 LINE OUT -> MM30).
 * - Cables de parcheo manual que interrumpen la normalización física del jack de destino
 *   exactamente igual que los jacks conmutados del PB44 original.
 */
export class Pb44PatchbayUnit {
  private mixerOutSelectors: [
    Pb44MixerOutSelect,
    Pb44MixerOutSelect,
    Pb44MixerOutSelect,
    Pb44MixerOutSelect,
  ] = ['tape-out', 'tape-out', 'tape-out', 'tape-out'];
  private readonly mixerOutSelCode = new Uint8Array(4); // 0=tape-out, 1=bus-l, 2=bus-r

  private recAccessoryPatched: [boolean, boolean, boolean, boolean] = [
    false,
    false,
    false,
    false,
  ];
  private replayAccessoryPatched: [boolean, boolean, boolean, boolean] = [
    false,
    false,
    false,
    false,
  ];
  private patchCords: Pb44PatchCord[] = [];

  // Lookup compacto destino -> código entero de fuente (-1 = normalizado, 0..9 = jack origen)
  private readonly recCordSourceIdx = new Int8Array([-1, -1, -1, -1]);
  private readonly replayCordSourceIdx = new Int8Array([-1, -1, -1, -1]);

  private readonly outScratch: Pb44SignalFrameOutput = {
    mt44LineIn: [0, 0, 0, 0],
    mm30TapeIn: [0, 0, 0, 0],
  };

  constructor(initialState?: Partial<Pb44SessionState>) {
    if (initialState) {
      this.restoreSessionState({
        ...createDefaultPb44SessionState(),
        ...initialState,
      });
    }
  }

  public setMixerOutSelector(trackNumber: Mt44TrackNumber, mode: Pb44MixerOutSelect): void {
    const idx = trackNumber - 1;
    this.mixerOutSelectors[idx] = mode;
    this.mixerOutSelCode[idx] = mode === 'bus-l' ? 1 : mode === 'bus-r' ? 2 : 0;
  }

  public getMixerOutSelector(trackNumber: Mt44TrackNumber): Pb44MixerOutSelect {
    return this.mixerOutSelectors[trackNumber - 1];
  }

  public setRecordingAccessoryPatched(trackNumber: Mt44TrackNumber, patched: boolean): void {
    this.recAccessoryPatched[trackNumber - 1] = Boolean(patched);
  }

  public isRecordingAccessoryPatched(trackNumber: Mt44TrackNumber): boolean {
    return this.recAccessoryPatched[trackNumber - 1];
  }

  public setReplayAccessoryPatched(trackNumber: Mt44TrackNumber, patched: boolean): void {
    this.replayAccessoryPatched[trackNumber - 1] = Boolean(patched);
  }

  public isReplayAccessoryPatched(trackNumber: Mt44TrackNumber): boolean {
    return this.replayAccessoryPatched[trackNumber - 1];
  }

  /**
   * Inserta un cable físico en el PB44. Si el jack de destino ya tenía otro cable,
   * lo reemplaza (un jack mono físico admite un único conector).
   */
  public connectPatchCord(from: Pb44SourceJackId, to: Pb44DestJackId): Pb44PatchCord {
    this.patchCords = this.patchCords.filter((c) => c.to !== to);
    const cord: Pb44PatchCord = {
      id: `pb44-${from}-to-${to}`,
      from,
      to,
    };
    this.patchCords.push(cord);
    this.rebuildCordLookup();
    return cord;
  }

  public disconnectPatchCordByDest(to: Pb44DestJackId): void {
    this.patchCords = this.patchCords.filter((c) => c.to !== to);
    this.rebuildCordLookup();
  }

  public clearAllPatchCords(): void {
    this.patchCords = [];
    this.rebuildCordLookup();
  }

  public getPatchCords(): readonly Pb44PatchCord[] {
    return this.patchCords;
  }

  public getReplayCordSourceIndex(channelIndex: number): number {
    return this.replayCordSourceIdx[channelIndex] ?? -1;
  }

  private rebuildCordLookup(): void {
    this.recCordSourceIdx.fill(-1);
    this.replayCordSourceIdx.fill(-1);
    for (let i = 0; i < this.patchCords.length; i++) {
      const cord = this.patchCords[i];
      const srcIdx = PB44_SOURCE_TO_IDX[cord.from];
      if (srcIdx === undefined) continue;
      const recSlot = PB44_REC_DEST_TO_IDX[cord.to];
      if (recSlot !== undefined) {
        this.recCordSourceIdx[recSlot] = srcIdx;
        continue;
      }
      const replaySlot = PB44_REPLAY_DEST_TO_IDX[cord.to];
      if (replaySlot !== undefined) {
        this.replayCordSourceIdx[replaySlot] = srcIdx;
      }
    }
  }

  private readSourceByIdx(
    srcIdx: number,
    mm30TapeOut: readonly [number, number, number, number],
    mm30LineOutL: number,
    mm30LineOutR: number,
    mt44LineOut: readonly [number, number, number, number]
  ): number {
    switch (srcIdx) {
      case 0:
        return mm30TapeOut[0];
      case 1:
        return mm30TapeOut[1];
      case 2:
        return mm30TapeOut[2];
      case 3:
        return mm30TapeOut[3];
      case 4:
        return mm30LineOutL;
      case 5:
        return mm30LineOutR;
      case 6:
        return mt44LineOut[0];
      case 7:
        return mt44LineOut[1];
      case 8:
        return mt44LineOut[2];
      case 9:
        return mt44LineOut[3];
      default:
        return 0;
    }
  }

  /**
   * Resuelve únicamente la ruta Replay (MT44 LINE OUT -> PB44 -> MM30 TAPE IN)
   * sin duplicar evaluaciones de Recording Accessory en el paso previo al mezclador.
   */
  public routeReplaySample(
    mt44LineOut: readonly [number, number, number, number],
    outMm30TapeIn: [number, number, number, number],
    accessory?: Pb44AccessoryProcessor
  ): void {
    const hasReplayExt = accessory?.hasExternalReplayInsert;
    const procReplayExt = accessory?.processReplayAccessory;
    for (let i = 0; i < 4; i++) {
      const srcIdx = this.replayCordSourceIdx[i];
      let replaySignal =
        srcIdx >= 0
          ? srcIdx >= 6
            ? mt44LineOut[srcIdx - 6]
            : 0
          : mt44LineOut[i];
      if (procReplayExt && (this.replayAccessoryPatched[i] || Boolean(hasReplayExt?.(i)))) {
        replaySignal = procReplayExt(i, replaySignal);
      }
      outMm30TapeIn[i] = replaySignal;
    }
  }

  /**
   * Resuelve únicamente la ruta Recording (MM30 TAPE OUT / L / R -> PB44 -> MT44 LINE IN).
   */
  public routeRecordingSample(
    mm30TapeOut: readonly [number, number, number, number],
    mm30LineOutL: number,
    mm30LineOutR: number,
    mt44LineOut: readonly [number, number, number, number],
    outMt44LineIn: [number, number, number, number],
    accessory?: Pb44AccessoryProcessor
  ): void {
    const hasRecExt = accessory?.hasExternalRecordingInsert;
    const procRecExt = accessory?.processRecordingAccessory;
    for (let i = 0; i < 4; i++) {
      const srcIdx = this.recCordSourceIdx[i];
      let recSignal: number;
      if (srcIdx >= 0) {
        recSignal = this.readSourceByIdx(
          srcIdx,
          mm30TapeOut,
          mm30LineOutL,
          mm30LineOutR,
          mt44LineOut
        );
      } else {
        const selCode = this.mixerOutSelCode[i];
        recSignal =
          selCode === 1 ? mm30LineOutL : selCode === 2 ? mm30LineOutR : mm30TapeOut[i];
      }
      if (procRecExt && (this.recAccessoryPatched[i] || Boolean(hasRecExt?.(i)))) {
        recSignal = procRecExt(i, recSignal);
      }
      outMt44LineIn[i] = recSignal;
    }
  }

  /**
   * Resuelve de forma estrictamente pasiva el ruteo de una muestra entre MM30 y MT44
   * aplicando normalización, selectores MIXER OUT, inserciones Recording/Replay Accessory
   * y cables manuales del PB44 (cero asignaciones por muestra).
   */
  public routeSample(
    frame: Pb44SignalFrameInput,
    accessory?: Pb44AccessoryProcessor
  ): Pb44SignalFrameOutput {
    const hasRecExt = accessory?.hasExternalRecordingInsert;
    const procRecExt = accessory?.processRecordingAccessory;
    const hasReplayExt = accessory?.hasExternalReplayInsert;
    const procReplayExt = accessory?.processReplayAccessory;

    for (let i = 0; i < 4; i++) {
      // 1. Ruta de GRABACIÓN hacia MT44 LINE IN (1–4)
      const manualRecIdx = this.recCordSourceIdx[i];
      let recSignal: number;
      if (manualRecIdx >= 0) {
        recSignal = this.readSourceByIdx(
          manualRecIdx,
          frame.mm30TapeOut,
          frame.mm30LineOutL,
          frame.mm30LineOutR,
          frame.mt44LineOut
        );
      } else {
        const selCode = this.mixerOutSelCode[i];
        recSignal =
          selCode === 1
            ? frame.mm30LineOutL
            : selCode === 2
            ? frame.mm30LineOutR
            : frame.mm30TapeOut[i];
      }

      if (procRecExt && (this.recAccessoryPatched[i] || Boolean(hasRecExt?.(i)))) {
        recSignal = procRecExt(i, recSignal);
      }
      this.outScratch.mt44LineIn[i] = recSignal;

      // 2. Ruta de REPRODUCCIÓN desde MT44 LINE OUT (1–4) hacia MM30 TAPE IN (1–4)
      const manualReplayIdx = this.replayCordSourceIdx[i];
      let replaySignal =
        manualReplayIdx >= 0
          ? this.readSourceByIdx(
              manualReplayIdx,
              frame.mm30TapeOut,
              frame.mm30LineOutL,
              frame.mm30LineOutR,
              frame.mt44LineOut
            )
          : frame.mt44LineOut[i];

      if (procReplayExt && (this.replayAccessoryPatched[i] || Boolean(hasReplayExt?.(i)))) {
        replaySignal = procReplayExt(i, replaySignal);
      }
      this.outScratch.mm30TapeIn[i] = replaySignal;
    }

    return this.outScratch;
  }

  public exportSessionState(): Pb44SessionState {
    return {
      mixerOutSelectors: [...this.mixerOutSelectors] as Pb44SessionState['mixerOutSelectors'],
      recAccessoryPatched: [...this.recAccessoryPatched] as Pb44SessionState['recAccessoryPatched'],
      replayAccessoryPatched: [
        ...this.replayAccessoryPatched,
      ] as Pb44SessionState['replayAccessoryPatched'],
      patchCords: this.patchCords.map((c) => ({ ...c })),
    };
  }

  public restoreSessionState(state: Pb44SessionState): void {
    for (let i = 0; i < 4; i++) {
      const sel = state.mixerOutSelectors?.[i];
      const resolved: Pb44MixerOutSelect =
        sel === 'bus-l' || sel === 'bus-r' ? sel : 'tape-out';
      this.mixerOutSelectors[i] = resolved;
      this.mixerOutSelCode[i] = resolved === 'bus-l' ? 1 : resolved === 'bus-r' ? 2 : 0;
      this.recAccessoryPatched[i] = Boolean(state.recAccessoryPatched?.[i]);
      this.replayAccessoryPatched[i] = Boolean(state.replayAccessoryPatched?.[i]);
    }
    this.patchCords = Array.isArray(state.patchCords)
      ? state.patchCords.map((c) => ({ ...c }))
      : [];
    this.rebuildCordLookup();
  }
}
