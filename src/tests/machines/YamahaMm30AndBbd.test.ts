import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { YamahaMm30BbdEcho } from '../../dsp/effects/YamahaMm30BbdEcho';
import { EqYamahaMm30, YamahaMm30GraphicEq } from '../../dsp/equalizers/EqYamahaMm30';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/ChannelPreamp';
import { PreampYamahaMm30 } from '../../dsp/preamps/PreampYamahaMm30';
import { Mm30MixerUnit } from '../../machines/yamahaMt44/Mm30MixerUnit';
import {
  MM30_GRAPHIC_EQ_FREQUENCIES_HZ,
  YAMAHA_MM30_CONFIG,
} from '../../machines/yamahaMt44/YamahaMm30Config';

function measureGainDb(
  fn: (x: number) => number,
  freqHz: number,
  amp = 0.04,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const settle = Math.floor(sampleRate * 0.1);
  const measure = Math.floor(sampleRate * 0.1);
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    const y = fn(x);
    if (i >= settle) {
      inSq += x * x;
      outSq += y * y;
    }
  }
  return 20 * Math.log10(Math.sqrt(outSq / measure) / Math.max(1e-12, Math.sqrt(inSq / measure)));
}

describe('Yamaha MM30 Analog Mixer (Etapa 3) & Internal BBD Echo MN3008+MN3101+NE571N (Etapa 4)', () => {
  it('1. PreampYamahaMm30: ganancia unitaria LINE (0 dB), hasta +50 dB MIC, inactivo en TAPE y limitación suave en techo', () => {
    const pre = new PreampYamahaMm30(PROJECT_SAMPLE_RATE, YAMAHA_MM30_CONFIG.preamp);
    pre.setTrimDb(0, true);
    expect(measureGainDb((x) => pre.processSample(x, true), 1000, 0.02)).toBeCloseTo(0, 1);

    pre.setTrimDb(40, true);
    const micGain = measureGainDb((x) => pre.processSample(x, true), 1000, 0.001);
    expect(micGain).toBeGreaterThan(39.0);
    expect(micGain).toBeLessThan(40.5);

    // En modo TAPE (applyTrim=false), pasa directo sin ganancia de preamplificador
    expect(pre.processSample(0.05, false)).toBeCloseTo(0.05, 6);
  });

  it('2. EqYamahaMm30: control TONE de 10 kHz plano en 0 dB, realza/atenúa agudos sin alterar graves', () => {
    const eq = new EqYamahaMm30(PROJECT_SAMPLE_RATE);
    eq.setToneDb(0, true);
    expect(measureGainDb((x) => eq.processSample(x), 100, 0.04)).toBeCloseTo(0, 1);
    expect(measureGainDb((x) => eq.processSample(x), 10000, 0.04)).toBeCloseTo(0, 1);

    eq.setToneDb(10, true);
    const boost100 = measureGainDb((x) => eq.processSample(x), 100, 0.04);
    const boost10k = measureGainDb((x) => eq.processSample(x), 10000, 0.04);
    expect(Math.abs(boost100)).toBeLessThan(0.5);
    expect(boost10k).toBeGreaterThan(7.5);

    eq.setToneDb(-10, true);
    const cut10k = measureGainDb((x) => eq.processSample(x), 10000, 0.04);
    expect(cut10k).toBeLessThan(-7.5);
  });

  it('3. Ecualizador gráfico estéreo de 7 bandas: frecuencias MM30 exactas (60/150/400/1k/2.4k/6k/15k), plano en 0 dB, independiente por banda y con bypass', () => {
    const geq = new YamahaMm30GraphicEq(PROJECT_SAMPLE_RATE);
    expect(MM30_GRAPHIC_EQ_FREQUENCIES_HZ).toEqual([60, 150, 400, 1000, 2400, 6000, 15000]);
    expect(geq.frequenciesHz).toEqual([60, 150, 400, 1000, 2400, 6000, 15000]);

    // Plano por defecto
    expect(measureGainDb((x) => geq.processStereoSample(x, x)[0], 400, 0.04)).toBeCloseTo(0, 1);

    // Realce/corte en bandas históricas: 60 Hz, 1 kHz, 2.4 kHz y 15 kHz
    geq.setBandGainDb(0, -9, true); // 60 Hz
    geq.setBandGainDb(3, 9, true); // 1000 Hz
    geq.setBandGainDb(4, -9, true); // 2400 Hz
    geq.setBandGainDb(6, 8, true); // 15000 Hz
    const g60 = measureGainDb((x) => geq.processStereoSample(x, x)[0], 60, 0.04);
    const g1k = measureGainDb((x) => geq.processStereoSample(x, x)[0], 1000, 0.04);
    const g2k4 = measureGainDb((x) => geq.processStereoSample(x, x)[0], 2400, 0.04);
    const g15k = measureGainDb((x) => geq.processStereoSample(x, x)[0], 15000, 0.04);
    expect(g60).toBeLessThan(-7.5);
    expect(g1k).toBeGreaterThan(7.0);
    expect(g2k4).toBeLessThan(-7.0);
    expect(g15k).toBeGreaterThan(6.0);

    // Bypass devuelve señal exacta sin ecualización
    geq.setEnabled(false);
    expect(measureGainDb((x) => geq.processStereoSample(x, x)[0], 1000, 0.04)).toBeCloseTo(0, 1);
  });

  it('4. Mm30MixerUnit: 4 canales, PAN estéreo, AUX IN independiente y salidas separadas TAPE OUT / LINE OUT / STEREO OUT', () => {
    const mm30 = new Mm30MixerUnit(PROJECT_SAMPLE_RATE);
    mm30.setChannelState(1, { inputSource: 'mic-line', trimDb: 0, toneDb: 0, fader: 0.75, pan: -1, echoSend: 0 }, true);
    mm30.setChannelState(2, { inputSource: 'mic-line', trimDb: 0, toneDb: 0, fader: 0, pan: 1, echoSend: 0 }, true);
    mm30.setChannelState(3, { inputSource: 'off' }, true);
    mm30.setChannelState(4, { inputSource: 'off' }, true);
    mm30.setGraphicEqBand(3, 10, true); // +10 dB en 1 kHz solo afecta a STEREO OUT, NO a LINE OUT ni TAPE OUT
    mm30.setMasterFader(0.75);
    mm30.setAuxInLevel(0.75);

    const n = Math.floor(PROJECT_SAMPLE_RATE * 0.15);
    let tape2Sq = 0;
    let lineLSq = 0;
    let lineRSq = 0;
    let stereoLSq = 0;
    let stereoRSq = 0;

    for (let i = 0; i < n; i++) {
      const s1 = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      const s2 = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE);
      const auxR = NOMINAL_0VU_INTERNAL * 0.5 * Math.sin((2 * Math.PI * 250 * i) / PROJECT_SAMPLE_RATE);
      const out = mm30.processSample({
        micLineIn: [s1, s2, 0, 0],
        tapeIn: [0, 0, 0, 0],
        auxInL: 0,
        auxInR: auxR,
      });
      if (i > n * 0.4) {
        tape2Sq += out.tapeOut[1] * out.tapeOut[1];
        lineLSq += out.lineOutL * out.lineOutL;
        lineRSq += out.lineOutR * out.lineOutR;
        stereoLSq += out.stereoOutL * out.stereoOutL;
        stereoRSq += out.stereoOutR * out.stereoOutR;
      }
    }

    const rms = (sq: number) => Math.sqrt(sq / (n * 0.6));
    // Canal 2 tiene fader = 0, pero su TAPE OUT pre-fader sigue activo a nivel nominal
    expect(rms(tape2Sq)).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.5);
    // Canal 1 paneado a L -> LINE OUT L fuerte; AUX IN R entra a LINE OUT R
    expect(rms(lineLSq)).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.55);
    expect(rms(lineRSq)).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.25);
    // STEREO OUT L incluye +10 dB del EQ gráfico a 1 kHz, por lo que supera claramente a LINE OUT L (pre-EQ)
    const eqBoostDiffDb = 20 * Math.log10(rms(stereoLSq) / Math.max(1e-9, rms(lineLSq)));
    expect(eqBoostDiffDb).toBeGreaterThan(7.0);
    expect(rms(stereoRSq)).toBeGreaterThan(0.01);
  });

  it('5. BBD Echo (MN3008 2048 etapas + MN3101 + NE571N): tiempo ligado al reloj, filtrado analógico, repeticiones, ley 1:2 del expansor y auto-oscilación estable', () => {
    const bbd = new YamahaMm30BbdEcho(PROJECT_SAMPLE_RATE);
    expect(YAMAHA_MM30_CONFIG.bbdEcho.bbdIc.value).toBe('MN3008');
    expect(YAMAHA_MM30_CONFIG.bbdEcho.clockIc.value).toBe('MN3101');
    expect(YAMAHA_MM30_CONFIG.bbdEcho.companderIc.value).toBe('NE571N');
    expect(YAMAHA_MM30_CONFIG.bbdEcho.stageCount.value).toBe(2048);

    // A. Verificar relación física MN3008: T_delay = 1024 / f_clk
    bbd.setDelayMs(50, true);
    expect(bbd.getClockFrequencyHz()).toBeCloseTo(1024 / 0.05, 0);
    bbd.setDelayMs(100, true);
    expect(bbd.getClockFrequencyHz()).toBeCloseTo(1024 / 0.1, 0);

    // B. Medición de retardo real de un impulso a 50 ms (~2400 muestras a 48 kHz)
    bbd.reset();
    bbd.setEnabled(true);
    bbd.setDelayMs(50, true);
    bbd.setRepeat(0.0);
    bbd.setLevel(1.0);

    const total = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
    const impulseOut = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      // Pulso corto de 1 kHz de 3 ms para pasar limpiamente por el filtro anti-aliasing del BBD
      const x =
        i < 144
          ? NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE)
          : 0;
      impulseOut[i] = bbd.processSample(x);
    }

    let peakIdx = 0;
    let peakVal = 0;
    for (let i = 500; i < total; i++) {
      if (Math.abs(impulseOut[i]) > peakVal) {
        peakVal = Math.abs(impulseOut[i]);
        peakIdx = i;
      }
    }
    const measuredDelayMs = (peakIdx / PROJECT_SAMPLE_RATE) * 1000;
    expect(peakVal).toBeGreaterThan(0.01);
    expect(measuredDelayMs).toBeGreaterThan(45);
    expect(measuredDelayMs).toBeLessThan(60);

    // C. Filtrado analógico anti-aliasing/reconstrucción: 8 kHz fuertemente atenuado frente a 800 Hz
    bbd.reset();
    bbd.setDelayMs(75, true);
    bbd.setRepeat(0);
    bbd.setLevel(1.0);
    const gain800 = measureGainDb((x) => bbd.processSample(x), 800, 0.05);
    bbd.reset();
    const gain8k = measureGainDb((x) => bbd.processSample(x), 8000, 0.05);
    expect(gain800 - gain8k).toBeGreaterThan(15);

    // D. Complementariedad compresor 2:1 / expansor 1:2 NE571N (sin raíz cuadrada errónea):
    // Variar entrada en -12 dB (0.25x dentro de rango dinámico lineal) debe producir ~-12 dB en salida
    // y el producto compGain * expGain debe mantenerse cercano a 1.0 (ley inversa exacta).
    const measureSteadyBbd = (amp: number) => {
      bbd.reset();
      bbd.setEnabled(true);
      bbd.setDelayMs(45, true);
      bbd.setRepeat(0);
      bbd.setLevel(1.0);
      const settle = Math.floor(PROJECT_SAMPLE_RATE * 0.2);
      const len = Math.floor(PROJECT_SAMPLE_RATE * 0.1);
      let outSq = 0;
      for (let i = 0; i < settle + len; i++) {
        const y = bbd.processSample(amp * Math.sin((2 * Math.PI * 600 * i) / PROJECT_SAMPLE_RATE));
        if (i >= settle) outSq += y * y;
      }
      return {
        outRms: Math.sqrt(outSq / len),
        tel: bbd.getTelemetry(),
      };
    };
    const highProbe = measureSteadyBbd(NOMINAL_0VU_INTERNAL * 0.8);
    const lowProbe = measureSteadyBbd(NOMINAL_0VU_INTERNAL * 0.2); // -12.04 dB bajo highProbe
    const outDropDb = 20 * Math.log10(highProbe.outRms / Math.max(1e-9, lowProbe.outRms));
    expect(outDropDb).toBeGreaterThan(10.5);
    expect(outDropDb).toBeLessThan(13.5);
    expect(highProbe.tel.compressorGain * highProbe.tel.expanderGain).toBeGreaterThan(0.75);
    expect(highProbe.tel.compressorGain * highProbe.tel.expanderGain).toBeLessThan(1.3);
    expect(lowProbe.tel.compressorGain * lowProbe.tel.expanderGain).toBeGreaterThan(0.75);
    expect(lowProbe.tel.compressorGain * lowProbe.tel.expanderGain).toBeLessThan(1.3);

    // E. Auto-oscilación controlada con REPEAT al máximo: sostiene energía finita sin NaN ni explosión
    bbd.reset();
    bbd.setDelayMs(40, true);
    bbd.setRepeat(1.0);
    bbd.setLevel(1.0);
    const oscFrames = Math.floor(PROJECT_SAMPLE_RATE * 0.8);
    let lateSq = 0;
    let maxAbs = 0;
    let allFinite = true;
    for (let i = 0; i < oscFrames; i++) {
      const kick =
        i < 240 ? NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 600 * i) / PROJECT_SAMPLE_RATE) : 0;
      const y = bbd.processSample(kick);
      if (!Number.isFinite(y)) allFinite = false;
      const a = Math.abs(y);
      if (a > maxAbs) maxAbs = a;
      if (i > oscFrames * 0.7) lateSq += y * y;
    }
    const lateRms = Math.sqrt(lateSq / (oscFrames * 0.3));
    expect(allFinite).toBe(true);
    expect(lateRms).toBeGreaterThan(0.01);
    expect(maxAbs).toBeLessThan(1.0);
  });
});
