import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { CLARION_5500_CONFIG } from './Clarion5500Config';
import type { Xa5500EchoMode, Xa5500EchoState } from './Clarion5500Types';

/**
 * Unidad de eco analógico integrada del Clarion XA-5500 (1983).
 *
 * Modos documentados en la reseña E&MM junio 1983:
 * - `'off'`: Bypass / silenciado.
 * - `'echo-1'`: Eco variable con controles continuos de retardo (Delay/Speed),
 *   repetición (Repeat/Intensity) y nivel (Level).
 * - `'echo-2'`: Slapback analógico pre-calibrado fijo (solo afectado por Level).
 *
 * Cero asignaciones en memoria dentro de `processSample()`.
 */
export class ClarionXa5500EchoUnit {
  public readonly sampleRate: number;
  private buffer: Float32Array | null = null;
  private readonly bufferCap: number;
  private readonly bufferMask: number;
  private writeIdx = 0;

  private mode: Xa5500EchoMode = 'off';
  private lastDelayMs = 145;
  private targetDelaySamples: number;
  private smoothedDelaySamples: number;
  private targetRepeat = 0.42;
  private smoothedRepeat = 0.42;
  private targetLevel = 0.45;
  private smoothedLevel = 0.45;

  private readonly fixedEcho2Samples: number;
  private readonly fixedEcho2Repeat: number;
  private readonly lpAlpha: number;
  private lpState = 0;
  private idleBypassed = true;

  constructor(sampleRate: number = PROJECT_SAMPLE_RATE) {
    this.sampleRate = sampleRate;
    // Potencia de 2 suficiente para >= 450 ms a cualquier sampleRate estándar
    const minLen = Math.ceil(sampleRate * 0.6);
    let cap = 1024;
    while (cap < minLen) cap <<= 1;
    this.bufferCap = cap;
    this.bufferMask = cap - 1;

    this.targetDelaySamples = Math.round((145 / 1000) * sampleRate);
    this.smoothedDelaySamples = this.targetDelaySamples;
    this.fixedEcho2Samples = Math.round(
      (CLARION_5500_CONFIG.xa5500.echo2FixedDelayMs.value / 1000) * sampleRate
    );
    this.fixedEcho2Repeat = CLARION_5500_CONFIG.xa5500.echo2FixedRepeat.value;

    const lpFc = Math.min(
      sampleRate * 0.4,
      CLARION_5500_CONFIG.xa5500.echoLowPassHz.value
    );
    const dt = 1 / Math.max(1, sampleRate);
    const rc = 1 / (2 * Math.PI * lpFc);
    this.lpAlpha = dt / (rc + dt);
  }

  private ensureBuffer(): Float32Array {
    if (!this.buffer) {
      this.buffer = new Float32Array(this.bufferCap);
    }
    return this.buffer;
  }

  public hasAllocatedBuffer(): boolean {
    return this.buffer !== null;
  }

  public reset(): void {
    if (this.mode === 'off') {
      this.buffer = null;
    } else if (this.buffer) {
      this.buffer.fill(0);
    }
    this.writeIdx = 0;
    this.lpState = 0;
    this.idleBypassed = this.mode === 'off';
  }

  public applyState(state: Xa5500EchoState, immediate = false): void {
    this.mode = state.mode;
    const ms = Math.max(35, Math.min(340, Number.isFinite(state.delayMs) ? state.delayMs : 145));
    this.lastDelayMs = ms;
    const samples = (ms / 1000) * this.sampleRate;
    this.targetDelaySamples = Math.max(16, Math.min(this.bufferCap - 4, samples));
    this.targetRepeat = Math.max(0, Math.min(0.88, Number.isFinite(state.repeat) ? state.repeat : 0.42));
    this.targetLevel = Math.max(0, Math.min(1, Number.isFinite(state.level) ? state.level : 0.45));

    if (this.mode !== 'off') {
      this.ensureBuffer();
      this.idleBypassed = false;
    }

    if (immediate) {
      this.smoothedDelaySamples = this.targetDelaySamples;
      this.smoothedRepeat = this.targetRepeat;
      this.smoothedLevel = this.mode === 'off' ? 0 : this.targetLevel;
      if (this.mode === 'off') {
        this.buffer = null;
        this.writeIdx = 0;
        this.lpState = 0;
        this.idleBypassed = true;
      }
    }
  }

  public setAutomationScalar(paramCode: number, value: number): void {
    if (!Number.isFinite(value)) return;
    if (paramCode === 7) {
      // MASTER_EXT_ECHO_MODE
      this.mode = value >= 1.5 ? 'echo-2' : value >= 0.5 ? 'echo-1' : 'off';
      if (this.mode !== 'off') {
        this.ensureBuffer();
        this.idleBypassed = false;
      }
    } else if (paramCode === 9) {
      // MASTER_EXT_ECHO_DELAY_MS
      const ms = Math.max(35, Math.min(340, value));
      if (Math.abs(ms - this.lastDelayMs) > 1e-4) {
        this.lastDelayMs = ms;
        const samples = (ms / 1000) * this.sampleRate;
        this.targetDelaySamples = Math.max(16, Math.min(this.bufferCap - 4, samples));
      }
    } else if (paramCode === 10) {
      // MASTER_EXT_ECHO_REPEAT
      this.targetRepeat = Math.max(0, Math.min(0.88, value));
    } else if (paramCode === 11) {
      // MASTER_EXT_ECHO_LEVEL
      this.targetLevel = Math.max(0, Math.min(1, value));
    }
  }

  public getMode(): Xa5500EchoMode {
    return this.mode;
  }

  public isActive(): boolean {
    return this.mode !== 'off' && this.targetLevel > 0.005;
  }

  public isSettled(): boolean {
    return this.idleBypassed && this.mode === 'off';
  }

  public processSample(inputMono: number): number {
    if (this.idleBypassed && this.mode === 'off') {
      return 0;
    }

    const cleanIn = Number.isFinite(inputMono) ? inputMono : 0;

    // Suavizado sin clics
    const dTarget = this.mode === 'echo-2' ? this.fixedEcho2Samples : this.targetDelaySamples;
    const rTarget = this.mode === 'echo-2' ? this.fixedEcho2Repeat : this.targetRepeat;
    const lTarget = this.mode === 'off' ? 0 : this.targetLevel;

    this.smoothedDelaySamples += (dTarget - this.smoothedDelaySamples) * 0.004;
    this.smoothedRepeat += (rTarget - this.smoothedRepeat) * 0.01;
    this.smoothedLevel += (lTarget - this.smoothedLevel) * 0.01;

    if (this.mode === 'off' && this.smoothedLevel <= 1e-6) {
      this.smoothedLevel = 0;
      this.buffer = null;
      this.writeIdx = 0;
      this.lpState = 0;
      this.idleBypassed = true;
      return 0;
    }

    const buf = this.ensureBuffer();
    // Lectura lineal interpolada en buffer circular
    const delaySamp = Math.max(4, Math.min(this.bufferCap - 4, this.smoothedDelaySamples));
    const readFloat = this.writeIdx - delaySamp;
    const idx0 = Math.floor(readFloat) & this.bufferMask;
    const idx1 = (idx0 + 1) & this.bufferMask;
    const frac = readFloat - Math.floor(readFloat);
    const delayedRaw = buf[idx0] * (1 - frac) + buf[idx1] * frac;

    // Coloración cálida BBD pasa-bajos en el lazo de realimentación + limitación suave
    this.lpState += (delayedRaw - this.lpState) * this.lpAlpha;
    const activeIn = this.mode === 'off' ? 0 : cleanIn;
    const fb = Math.tanh(activeIn + this.lpState * this.smoothedRepeat);

    buf[this.writeIdx] = fb;
    this.writeIdx = (this.writeIdx + 1) & this.bufferMask;

    if (this.mode === 'off' && this.smoothedLevel < 1e-4) {
      return 0;
    }

    return this.lpState * this.smoothedLevel;
  }
}
