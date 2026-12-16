import type { MachineId } from '../Machine';

export type CutecMr402ChannelStatus = 'record' | 'play' | 'send';
export type CutecMr402InputSource = 'mic' | 'line';
export type CutecMr402MonitorMode = 'monitor' | 'mixdown';

export interface CutecMr402ChannelState {
  channelNumber: 1 | 2 | 3 | 4;
  /** Selector de entrada física: jack 1/4" frontal MIC (-60 dBV) o RCA posterior LINE IN (-20 dBV) */
  inputSource: CutecMr402InputSource;
  /** Conmutador excluyente de canal: RECORD / PLAY / SEND */
  status: CutecMr402ChannelStatus;
  /** Fader vertical de 45 mm (escala 0-10 normalizada 0..1): nivel hacia etapa de grabación */
  recordLevel: number;
  /** Control rotativo OUTPUT LEVEL (0..1): nivel off-tape y envío al bus SEND */
  outputLevel: number;
  /** Control rotativo PAN (-1..+1, centro=0): paneo estéreo en mixdown y monitorización */
  pan: number;
  /** Dispositivo de entrada física en C.A.S.E. */
  audioInputDeviceId?: string | null;
  audioInputChannel?: number;
  /** Modelo PRE opcional si se intercambia desde el catálogo de hardware PRE */
  preampModelId?: MachineId;
  /** Modelo EQ intercambiable opcional (por defecto 'cutec-mr402' = slot vacío sin EQ propio) */
  eqModelId?: MachineId;
  eqLowMidFreqHz?: number;
  eqLowMidGainDb?: number;
  eqMidHighFreqHz?: number;
  eqMidHighGainDb?: number;
  eqHighFreqHz?: number;
  eqHighGainDb?: number;
}

export interface CutecMr402SystemSessionExtension {
  schemaVersion: 1;
  /** Interruptor Power On/Off en el chasis del MR402 */
  powerOn: boolean;
  /** 4 canales independientes idénticos */
  channels: [
    CutecMr402ChannelState,
    CutecMr402ChannelState,
    CutecMr402ChannelState,
    CutecMr402ChannelState,
  ];
  /** Fader estéreo MASTER en panel violeta: controla MIXDOWN OUT (-20 dBV) */
  masterFader: number;
  /** Selección de escucha: MONITOR (pistas mono seleccionadas) o MIXDOWN (estéreo) */
  monitorMode: CutecMr402MonitorMode;
  /** 4 pulsadores TRACK 1..4 del bus MONITOR (suma en mono por auriculares) */
  monitorTracks: [boolean, boolean, boolean, boolean];
  /** Nivel de salida de auriculares estéreo (8 Ω especificados) */
  phonesLevel: number;
  /** Control Pitch variable ±10% (-0.1..+0.1) */
  pitchFraction: number;
  /** Interruptor Memory Stop (detiene FF/REW al cruzar 000 del contador mecánico) */
  memoryStopEnabled: boolean;
  /** Estado de compuerta de cassette (EJECT detiene transporte y expulsa bandeja) */
  cassetteInserted: boolean;
  /**
   * Estado transitorio del pedal REMOTE FOOTSWITCH (Punch-In/Out durante PLAY).
   * Siempre se normaliza a `false` al cargar o restaurar sesión para impedir grabación accidental.
   */
  remotePunchActive: boolean;
}

export interface CutecMr402TelemetryData {
  /** 4 VU meters iluminados individuales (nivel calibrado 0 VU ≈ 1.0) */
  vuLevels: [number, number, number, number];
  /** Modo que alimenta cada VU meter según el estado RECORD / PLAY / SEND */
  vuModes: [
    CutecMr402ChannelStatus,
    CutecMr402ChannelStatus,
    CutecMr402ChannelStatus,
    CutecMr402ChannelStatus,
  ];
  /** LED rojo de grabación activo */
  recordLedActive: boolean;
  /** LED verde de reproducción activo */
  playLedActive: boolean;
  /** LED verde de pausa activo */
  pauseLedActive: boolean;
  /** Destello informativo cuando se pulsa REC sin PLAY desde STOP/PAUSE */
  recordInterlockFlash: boolean;
  /** Indica que Memory Stop detuvo FF/REW en 000 */
  memoryStopTriggered: boolean;
  /** True cuando hay audio off-tape SEND atravesando el filtro de compensación HF hacia RECORD */
  bounceHfCompensationActive: boolean;
  /** Lectura del contador mecánico de 3 dígitos (000..999) */
  mechanicalCounterDigits: string;
  /** Pitch actual (-0.1..+0.1) */
  pitchFraction: number;
  /** Niveles instantáneos/RMS de 4× RCA LINE OUT (-20 dBV) */
  lineOutLevels: [number, number, number, number];
  /** Niveles estéreo de los 2 pares paralelos MIXDOWN OUT (-20 dBV) */
  mixdownOutLevels: [number, number];
  /** Niveles estéreo en salida PHONES (8 Ω) */
  phonesOutLevels: [number, number];
}
