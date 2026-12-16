import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { MT44_DOLBY_NE652_CONFIG } from '../../dsp/noise-reduction/Mt44DolbyNe652';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/ChannelPreamp';
import { Mt44RecorderUnit } from '../../machines/yamahaMt44/Mt44RecorderUnit';
import {
  YAMAHA_MT44_CONFIG,
  YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
  YAMAHA_MT44_STEREO_CASSETTE_FORMAT,
} from '../../machines/yamahaMt44/YamahaMt44Config';
import {
  createDefaultYamahaMt44SystemSessionExtension,
  getMachineSessionExtension,
  setMachineSessionExtension,
} from '../../session/MachineSessionExtensions';
import {
  CaseSession,
  createInitialSessionForMachine,
  normalizeLoadedSession,
} from '../../session/Session';

function makeSine(
  length: number,
  freqHz: number,
  peakAmp: number,
  sampleRate = PROJECT_SAMPLE_RATE
): Float32Array {
  const buf = new Float32Array(length);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < length; i++) {
    buf[i] = peakAmp * Math.sin(w * i);
  }
  return buf;
}

function measureRms(buf: Float32Array, startFrac = 0.25, endFrac = 0.85): number {
  const start = Math.floor(buf.length * startFrac);
  const end = Math.max(start + 1, Math.floor(buf.length * endFrac));
  let sumSq = 0;
  for (let i = start; i < end; i++) {
    sumSq += buf[i] * buf[i];
  }
  return Math.sqrt(sumSq / (end - start));
}

/**
 * Mide la amplitud RMS de un componente sinusoidal sobre cinta analógica con wow & flutter real.
 * Divide el tramo en ventanas Hann cortas (~20 ms) y sigue el pico de portadora dentro de ±0.4 %
 * de `targetFreqHz`, evitando cancelación artificial por modulación FM (0.06 % WRMS) en 5–14 kHz
 * sin perder selectividad para armónicos, diafonía ni borrado > 70 dB.
 */
function measureToneComponentRms(
  buf: Float32Array,
  targetFreqHz: number,
  startFrac = 0.25,
  endFrac = 0.85,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const start = Math.floor(buf.length * startFrac);
  const end = Math.max(start + 1, Math.floor(buf.length * endFrac));
  const totalLen = end - start;
  const isHighFreqCarrier = targetFreqHz >= 2000;
  const segLen = isHighFreqCarrier
    ? Math.min(totalLen, Math.max(512, Math.floor(sampleRate * 0.025)))
    : totalLen;
  const segCount = Math.max(1, Math.floor(totalLen / segLen));

  // Sondeo fino ±0.35 % para portadoras HF afectadas por FM de wow/flutter; bin exacto en LF para máxima discriminación de piso de ruido
  const offsets = isHighFreqCarrier
    ? [-0.0035, -0.0023, -0.0012, 0, 0.0012, 0.0023, 0.0035]
    : [0];
  let sumPower = 0;

  for (let seg = 0; seg < segCount; seg++) {
    const segStart = start + seg * segLen;
    let bestRms = 0;

    for (let o = 0; o < offsets.length; o++) {
      const f = targetFreqHz * (1 + offsets[o]);
      const w = (2 * Math.PI * f) / sampleRate;
      let re = 0;
      let im = 0;
      let winSum = 0;
      for (let i = 0; i < segLen; i++) {
        const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (segLen - 1)));
        const x = buf[segStart + i] * hann;
        re += x * Math.cos(w * i);
        im -= x * Math.sin(w * i);
        winSum += hann;
      }
      const rms = (Math.sqrt(re * re + im * im) / Math.max(1e-9, winSum)) * Math.SQRT2;
      if (rms > bestRms) bestRms = rms;
    }

    sumPower += bestRms * bestRms;
  }

  return Math.sqrt(sumPower / segCount);
}

/**
 * Estima la frecuencia dominante mediante cruces por cero ascendentes en un tramo estable.
 */
function estimateFrequencyZeroCrossing(
  buf: Float32Array,
  startFrac = 0.25,
  endFrac = 0.85,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const start = Math.floor(buf.length * startFrac);
  const end = Math.floor(buf.length * endFrac);
  const crossings: number[] = [];
  for (let i = start + 1; i < end; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) {
      const frac = -buf[i - 1] / (buf[i] - buf[i - 1]);
      crossings.push(i - 1 + frac);
    }
  }
  if (crossings.length < 2) return 0;
  const avgPeriod =
    (crossings[crossings.length - 1] - crossings[0]) / (crossings.length - 1);
  return sampleRate / avgPeriod;
}

function recordAndPlayTrack1(
  mt44: Mt44RecorderUnit,
  input: Float32Array,
  options?: {
    recordDolby?: 'off' | 'dolby-b' | 'dolby-c';
    playbackDolby?: 'off' | 'dolby-b' | 'dolby-c';
    recLevel?: number;
  }
): Float32Array {
  const recDolby = options?.recordDolby ?? 'off';
  const pbDolby = options?.playbackDolby ?? recDolby;
  const recLevel = options?.recLevel ?? 0.75;

  mt44.pressStop();
  mt44.seekToMeters(0);
  mt44.setTrackDolbyMode(1, recDolby);
  mt44.setTrackRecLevel(1, recLevel);
  mt44.setTrackMode(1, 'rec');
  mt44.pressRecord();
  mt44.processBlock([input, null, null, null], input.length);
  mt44.pressStop();

  mt44.seekToMeters(0);
  mt44.setTrackMode(1, 'play');
  mt44.setTrackDolbyMode(1, pbDolby);
  mt44.pressPlay();
  const pb = mt44.processBlock([null, null, null, null], input.length);
  mt44.pressStop();
  return pb.lineOut[0];
}

describe('Yamaha MT44 Multitrack Cassette Recorder (1983) — Etapa 2', () => {
  it('1. Documenta especificaciones históricas verificadas (1983) y clasifica honestamente APPROXIMATION y PENDING', () => {
    expect(YAMAHA_MT44_CONFIG.releaseYear.value).toBe(1983);
    expect(YAMAHA_MT44_CONFIG.releaseYear.certainty).toBe('VERIFIED');
    expect(YAMAHA_MT44_CONFIG.transportMechanism.value).toBe('CM270A');
    expect(YAMAHA_MT44_CONFIG.dolbyIcFamily.value).toBe('NE652 / NE654');
    expect(YAMAHA_MT44_CONFIG.tapeSpeed.nominalSpeedCmPerSec).toBeCloseTo(4.75, 4);
    expect(YAMAHA_MT44_CONFIG.transport.pitchRangeFraction.value).toBeCloseTo(0.10, 4);
    expect(YAMAHA_MT44_CONFIG.transport.wowFlutterRmsJisPercent.value).toBeCloseTo(0.06, 4);
    expect(YAMAHA_MT44_CONFIG.heads.tapeEqMicroseconds.value).toBe(70);
    expect(YAMAHA_MT44_CONFIG.bias.oscillatorFrequencyHz.value).toBe(85000);
    expect(YAMAHA_MT44_CONFIG.io.lineInImpedanceOhms.value).toBe(50000);
    expect(YAMAHA_MT44_CONFIG.io.lineOutImpedanceOhms.value).toBe(2500);
    expect(YAMAHA_MT44_CONFIG.performance.freqMinHz.value).toBe(40);
    expect(YAMAHA_MT44_CONFIG.performance.freqMaxHz.value).toBe(14000);
    expect(YAMAHA_MT44_CONFIG.performance.freqToleranceDb.value).toBe(3.0);
    expect(YAMAHA_MT44_CONFIG.performance.thdMaxPercentAtNominal.value).toBe(1.0);
    expect(YAMAHA_MT44_CONFIG.performance.channelSeparationMinDb.value).toBe(50);
    expect(YAMAHA_MT44_CONFIG.performance.erasureMinDb.value).toBe(70);
    expect(YAMAHA_MT44_CONFIG.performance.snrNoDolbyDb.value).toBe(55);
    expect(YAMAHA_MT44_CONFIG.performance.snrDolbyBDb.value).toBe(63);
    expect(YAMAHA_MT44_CONFIG.performance.snrDolbyCDb.value).toBe(67);
    expect(YAMAHA_MT44_CONFIG.performance.rewindTimeC60Seconds.value).toBe(90);
    expect(YAMAHA_MT44_CONFIG.metering.greenMinDb.value).toBe(-20);
    expect(YAMAHA_MT44_CONFIG.metering.greenMaxDb.value).toBe(-3);
    expect(YAMAHA_MT44_CONFIG.metering.redMinDb.value).toBe(0);
    expect(YAMAHA_MT44_CONFIG.metering.redMaxDb.value).toBe(6);

    // Parámetros explícitamente PENDING / APPROXIMATION
    expect(YAMAHA_MT44_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_CONFIG.dspCalibration.measuredMagneticHysteresisCurves.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_CONFIG.dspCalibration.measuredRecPbCurves.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_CONFIG.dspCalibration.measuredHissSpectrum.certainty).toBe('PENDING');
    expect(MT44_DOLBY_NE652_CONFIG.measuredNe652Curve.certainty).toBe('PENDING');
    expect(YAMAHA_MT44_CONFIG.dspCalibration.molSaturationThresholdInternal.certainty).toBe('APPROXIMATION');

    // Formatos de cassette: C-60 = 30 min a 4.75 cm/s (85.5 m)
    expect(YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.physicalLengthMeters?.['C-60']).toBeCloseTo(85.5, 2);
    expect(YAMAHA_MT44_STEREO_CASSETTE_FORMAT.trackCount).toBe(2);
  });

  it('2. Grabación y reproducción de onda senoidal a 1 kHz conserva frecuencia y nivel nominal', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.45);
    const sine1k = makeSine(frames, 1000, NOMINAL_0VU_INTERNAL);

    const out = recordAndPlayTrack1(mt44, sine1k, { recordDolby: 'off' });

    const inRms = measureRms(sine1k);
    const outRms = measureRms(out);
    const gainDb = 20 * Math.log10(outRms / inRms);
    const measuredFreq = estimateFrequencyZeroCrossing(out);

    expect(gainDb).toBeGreaterThan(-1.5);
    expect(gainDb).toBeLessThan(1.5);
    expect(measuredFreq).toBeGreaterThan(994);
    expect(measuredFreq).toBeLessThan(1006);
  });

  it('3. Respuesta en frecuencia REC/PB cumple 40 Hz–14 kHz dentro de ±3 dB a nivel nominal', () => {
    const testFreqs = [40, 100, 315, 1000, 4000, 10000, 14000];
    const resultsDb: Record<number, number> = {};
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.4);
    // Nivel de calibración de respuesta en frecuencia (-10 dB bajo 0 VU nominal para evitar SOL)
    const testAmp = NOMINAL_0VU_INTERNAL * 0.316;

    for (const freq of testFreqs) {
      const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      const sine = makeSine(frames, freq, testAmp);
      const out = recordAndPlayTrack1(mt44, sine, { recordDolby: 'off' });
      const inTone = measureToneComponentRms(sine, freq);
      const outTone = measureToneComponentRms(out, freq);
      resultsDb[freq] = 20 * Math.log10(Math.max(1e-9, outTone) / Math.max(1e-9, inTone));
    }

    const ref1k = resultsDb[1000];
    for (const freq of testFreqs) {
      const relDb = resultsDb[freq] - ref1k;
      expect(relDb).toBeGreaterThanOrEqual(-3.0);
      expect(relDb).toBeLessThanOrEqual(3.0);
    }

    // Por encima de la banda especificada (18 kHz) debe caer de forma realista
    const mt44High = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const sine18k = makeSine(frames, 18000, testAmp);
    const out18k = recordAndPlayTrack1(mt44High, sine18k, { recordDolby: 'off' });
    const resp18k =
      20 *
        Math.log10(
          measureToneComponentRms(out18k, 18000) / measureToneComponentRms(sine18k, 18000)
        ) -
      ref1k;
    expect(resp18k).toBeLessThan(-2.5);
  });

  it('4. Saturación magnética progresiva: THD < 1 % a nivel nominal, sube con +6/+9 dB y pérdida HF creciente con nivel', () => {
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.45);
    const measureThdPercent = (peakAmp: number): number => {
      const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      const sine = makeSine(frames, 315, peakAmp);
      const out = recordAndPlayTrack1(mt44, sine, { recordDolby: 'off' });
      const h1 = measureToneComponentRms(out, 315);
      const h2 = measureToneComponentRms(out, 630);
      const h3 = measureToneComponentRms(out, 945);
      const h4 = measureToneComponentRms(out, 1260);
      const h5 = measureToneComponentRms(out, 1575);
      const harmRms = Math.sqrt(h2 * h2 + h3 * h3 + h4 * h4 + h5 * h5);
      return (harmRms / Math.max(1e-9, h1)) * 100;
    };

    const thdNominal = measureThdPercent(NOMINAL_0VU_INTERNAL); // 0 dB nominal
    const thdPlus6 = measureThdPercent(NOMINAL_0VU_INTERNAL * 2.0); // +6 dB
    const thdPlus10 = measureThdPercent(NOMINAL_0VU_INTERNAL * 3.16); // +10 dB

    expect(thdNominal).toBeLessThan(1.0);
    expect(thdPlus6).toBeGreaterThan(thdNominal * 1.8);
    expect(thdPlus10).toBeGreaterThan(thdPlus6 * 1.4);

    // Pérdida de agudos dependiente del nivel (SOL a 10 kHz vs 1 kHz)
    const measureHfRelativeDb = (amp: number): number => {
      const mt1 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      const mt2 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      const s1k = makeSine(frames, 1000, amp);
      const s10k = makeSine(frames, 10000, amp);
      const o1k = recordAndPlayTrack1(mt1, s1k);
      const o10k = recordAndPlayTrack1(mt2, s10k);
      return (
        20 * Math.log10(measureToneComponentRms(o10k, 10000) / measureToneComponentRms(o1k, 1000))
      );
    };

    const hfAtLow = measureHfRelativeDb(NOMINAL_0VU_INTERNAL * 0.35);
    const hfAtHot = measureHfRelativeDb(NOMINAL_0VU_INTERNAL * 2.5);
    expect(hfAtHot).toBeLessThan(hfAtLow - 1.5);
  });

  it('5. Dolby OFF vs Dolby B vs Dolby C: jerarquía de SNR (55 / 63 / 67 dB), complementariedad, mismatch y bombeo percusivo', () => {
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.55);

    const measureSnrDb = (mode: 'off' | 'dolby-b' | 'dolby-c'): number => {
      const mtSig = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      const nominalSine = makeSine(frames, 1000, NOMINAL_0VU_INTERNAL);
      const sigOut = recordAndPlayTrack1(mtSig, nominalSine, {
        recordDolby: mode,
        playbackDolby: mode,
      });
      const sigRms = measureToneComponentRms(sigOut, 1000);

      const mtNoise = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
      const silence = new Float32Array(frames);
      const noiseOut = recordAndPlayTrack1(mtNoise, silence, {
        recordDolby: mode,
        playbackDolby: mode,
      });
      const noiseRms = measureRms(noiseOut, 0.3, 0.9);
      return 20 * Math.log10(sigRms / Math.max(1e-12, noiseRms));
    };

    const snrOff = measureSnrDb('off');
    const snrB = measureSnrDb('dolby-b');
    const snrC = measureSnrDb('dolby-c');

    // Especificación Yamaha MT44: 55 dB (OFF), 63 dB (B), 67 dB (C)
    expect(snrOff).toBeGreaterThan(52.5);
    expect(snrOff).toBeLessThan(58.5);
    expect(snrB).toBeGreaterThan(snrOff + 5.0);
    expect(snrB).toBeGreaterThan(60.0);
    expect(snrC).toBeGreaterThan(snrB + 2.0);
    expect(snrC).toBeGreaterThan(65.0);

    // Complementariedad encode/decode a bajo nivel en 5 kHz (-24 dB bajo nominal)
    const quiet5k = makeSine(frames, 5000, NOMINAL_0VU_INTERNAL * 0.063);
    const in5kRms = measureToneComponentRms(quiet5k, 5000);

    const mtMatchedB = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const outMatchedB = recordAndPlayTrack1(mtMatchedB, quiet5k, {
      recordDolby: 'dolby-b',
      playbackDolby: 'dolby-b',
    });
    const matchedBGainDb = 20 * Math.log10(measureToneComponentRms(outMatchedB, 5000) / in5kRms);
    expect(Math.abs(matchedBGainDb)).toBeLessThan(2.0);

    const mtMatchedC = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const outMatchedC = recordAndPlayTrack1(mtMatchedC, quiet5k, {
      recordDolby: 'dolby-c',
      playbackDolby: 'dolby-c',
    });
    const matchedCGainDb = 20 * Math.log10(measureToneComponentRms(outMatchedC, 5000) / in5kRms);
    expect(Math.abs(matchedCGainDb)).toBeLessThan(2.5);

    // Reproducción con Dolby INCORRECTO (mismatch):
    // 1) Grabado con Dolby C -> reproducido con Dolby OFF: realce agudo pronunciado (> +8 dB)
    const mtMismatchCOff = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const outCOff = recordAndPlayTrack1(mtMismatchCOff, quiet5k, {
      recordDolby: 'dolby-c',
      playbackDolby: 'off',
    });
    const cOffGainDb = 20 * Math.log10(measureToneComponentRms(outCOff, 5000) / in5kRms);
    expect(cOffGainDb).toBeGreaterThan(8.0);
    // Verificar que los metadatos de la región registran que fue grabada con Dolby C
    expect(mtMismatchCOff.getRecordedDolbyModeAtPosition(1, 0.005)).toBe('dolby-c');

    // 2) Grabado sin Dolby (OFF) -> reproducido con Dolby C: pérdida aguda severa (< -8 dB)
    const mtMismatchOffC = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const outOffC = recordAndPlayTrack1(mtMismatchOffC, quiet5k, {
      recordDolby: 'off',
      playbackDolby: 'dolby-c',
    });
    const offCGainDb = 20 * Math.log10(measureToneComponentRms(outOffC, 5000) / in5kRms);
    expect(offCGainDb).toBeLessThan(-8.0);

    // Bombeo / respiración (pumping / breathing) en Dolby C ante transitorio percusivo:
    // Tras un burst agudo fuerte, el ruido de fondo durante los primeros ~18 ms de caída
    // debe ser mayor que el ruido en reposo una vez cerrada la envolvente (~220 ms después).
    const mtPump = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const pumpLen = Math.floor(PROJECT_SAMPLE_RATE * 0.55);
    const percussive = new Float32Array(pumpLen);
    const burstStart = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
    const burstEnd = Math.floor(PROJECT_SAMPLE_RATE * 0.145); // 25 ms burst agudo
    for (let i = burstStart; i < burstEnd; i++) {
      const env = Math.sin((Math.PI * (i - burstStart)) / (burstEnd - burstStart));
      percussive[i] =
        NOMINAL_0VU_INTERNAL * 1.4 * env * Math.sin((2 * Math.PI * 4500 * i) / PROJECT_SAMPLE_RATE);
    }
    const pumpOut = recordAndPlayTrack1(mtPump, percussive, {
      recordDolby: 'dolby-c',
      playbackDolby: 'dolby-c',
    });
    const tailImmediate = measureRms(
      pumpOut.subarray(burstEnd + 96, burstEnd + Math.floor(PROJECT_SAMPLE_RATE * 0.025)),
      0,
      1
    );
    const tailSettled = measureRms(
      pumpOut.subarray(
        burstEnd + Math.floor(PROJECT_SAMPLE_RATE * 0.25),
        burstEnd + Math.floor(PROJECT_SAMPLE_RATE * 0.38)
      ),
      0,
      1
    );
    expect(tailImmediate).toBeGreaterThan(tailSettled * 1.25);
  });

  it('6. Cuatro pistas independientes y separación entre canales > 50 dB', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.4);
    const freqs = [330, 660, 1320, 2640] as const;

    // Grabación independiente de las 4 pistas simultáneamente
    mt44.setTrackMode(1, 'rec');
    mt44.setTrackMode(2, 'rec');
    mt44.setTrackMode(3, 'rec');
    mt44.setTrackMode(4, 'rec');
    mt44.pressRecord();
    mt44.processBlock(
      [
        makeSine(frames, freqs[0], NOMINAL_0VU_INTERNAL),
        makeSine(frames, freqs[1], NOMINAL_0VU_INTERNAL),
        makeSine(frames, freqs[2], NOMINAL_0VU_INTERNAL),
        makeSine(frames, freqs[3], NOMINAL_0VU_INTERNAL),
      ],
      frames
    );
    mt44.pressStop();

    mt44.seekToMeters(0);
    mt44.setTrackMode(1, 'play');
    mt44.setTrackMode(2, 'play');
    mt44.setTrackMode(3, 'play');
    mt44.setTrackMode(4, 'play');
    mt44.pressPlay();
    const pbAll = mt44.processBlock([null, null, null, null], frames);
    mt44.pressStop();

    for (let t = 0; t < 4; t++) {
      const est = estimateFrequencyZeroCrossing(pbAll.lineOut[t]);
      expect(est).toBeGreaterThan(freqs[t] * 0.985);
      expect(est).toBeLessThan(freqs[t] * 1.015);
    }

    // Medición exacta de separación entre canales > 50 dB (grabar solo pista 1, medir fuga en pista 2)
    const mtSep = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const tone1k = makeSine(frames, 1000, NOMINAL_0VU_INTERNAL);
    mtSep.setTrackMode(1, 'rec');
    mtSep.pressRecord();
    mtSep.processBlock([tone1k, null, null, null], frames);
    mtSep.pressStop();

    mtSep.seekToMeters(0);
    mtSep.setTrackMode(1, 'play');
    mtSep.pressPlay();
    const pbSep = mtSep.processBlock([null, null, null, null], frames);
    mtSep.pressStop();

    const t1Level = measureToneComponentRms(pbSep.lineOut[0], 1000);
    const t2Leak = measureToneComponentRms(pbSep.lineOut[1], 1000);
    const separationDb = 20 * Math.log10(t1Level / Math.max(1e-12, t2Leak));
    expect(separationDb).toBeGreaterThan(50);
  });

  it('7. Sobrescritura sobre material previo aplica borrado Ferrita > 70 dB', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.45);
    const oldTone = makeSine(frames, 440, NOMINAL_0VU_INTERNAL);
    const newTone = makeSine(frames, 1800, NOMINAL_0VU_INTERNAL);

    // Primera grabación (440 Hz)
    mt44.setTrackMode(1, 'rec');
    mt44.pressRecord();
    mt44.processBlock([oldTone, null, null, null], frames);
    mt44.pressStop();

    // Sobrescritura encima (1800 Hz)
    mt44.seekToMeters(0);
    mt44.pressRecord();
    mt44.processBlock([newTone, null, null, null], frames);
    mt44.pressStop();

    // Reproducción y medición de borrado del componente antiguo (440 Hz)
    mt44.seekToMeters(0);
    mt44.setTrackMode(1, 'play');
    mt44.pressPlay();
    const pb = mt44.processBlock([null, null, null, null], frames);
    mt44.pressStop();

    const newLevel = measureToneComponentRms(pb.lineOut[0], 1800);
    const residualOld = measureToneComponentRms(pb.lineOut[0], 440);
    const erasureDb = 20 * Math.log10(newLevel / Math.max(1e-12, residualOld));

    expect(erasureDb).toBeGreaterThan(70);
  });

  it('8. REC MUTE graba silencio magnético real (borrado > 70 dB, piso físico no cero) y no silencia pistas en reproducción', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.45);
    const toneT1 = makeSine(frames, 500, NOMINAL_0VU_INTERNAL);
    const toneT2 = makeSine(frames, 1200, NOMINAL_0VU_INTERNAL);

    // Grabar pista 1 y pista 2
    mt44.setTrackMode(1, 'rec');
    mt44.setTrackMode(2, 'rec');
    mt44.pressRecord();
    mt44.processBlock([toneT1, toneT2, null, null], frames);
    mt44.pressStop();

    // Volver al inicio: armar solo pista 1, dejar pista 2 en PLAY, activar REC MUTE durante grabación
    mt44.seekToMeters(0);
    mt44.setTrackMode(1, 'rec');
    mt44.setTrackMode(2, 'play');
    mt44.pressRecord();
    expect(mt44.setRecMute(true)).toBe(true);
    const hotInputDuringMute = makeSine(frames, 800, NOMINAL_0VU_INTERNAL);
    const recMuteBlock = mt44.processBlock([hotInputDuringMute, null, null, null], frames);
    mt44.pressStop();

    // Pista 2 debe haberse reproducido sin interrupción durante REC MUTE en pista 1
    const t2DuringRecMute = measureToneComponentRms(recMuteBlock.lineOut[1], 1200);
    expect(t2DuringRecMute).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.45);

    // Verificar en cinta física (SparseTapeMedium) que pista 1 NO contiene ceros digitales puros
    let nonZeroTapeSamples = 0;
    const sampleCheckStart = Math.floor(frames * 0.2);
    const sampleCheckEnd = Math.floor(frames * 0.8);
    for (let s = sampleCheckStart; s < sampleCheckEnd; s++) {
      if (mt44.tapeMedium.readSample(0, s) !== 0) {
        nonZeroTapeSamples++;
      }
    }
    expect(nonZeroTapeSamples).toBeGreaterThan((sampleCheckEnd - sampleCheckStart) * 0.95);

    // Reproducir pista 1: tanto el 500 Hz previo como el 800 Hz silenciado deben estar > 70 dB abajo,
    // pero con piso de ruido magnético real presente
    mt44.seekToMeters(0);
    mt44.setTrackMode(1, 'play');
    mt44.pressPlay();
    const pb = mt44.processBlock([null, null, null, null], frames);
    mt44.pressStop();

    const residual500 = measureToneComponentRms(pb.lineOut[0], 500);
    const leaked800 = measureToneComponentRms(pb.lineOut[0], 800);
    const noiseFloorRms = measureRms(pb.lineOut[0]);
    const nomRms = NOMINAL_0VU_INTERNAL / Math.SQRT2;

    expect(20 * Math.log10(nomRms / Math.max(1e-12, residual500))).toBeGreaterThan(70);
    expect(20 * Math.log10(nomRms / Math.max(1e-12, leaked800))).toBeGreaterThan(70);
    expect(noiseFloorRms).toBeGreaterThan(1e-5);
  });

  it('9. Punch-in y punch-out individual en caliente durante PLAY sin alterar otras pistas', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    const segFrames = Math.floor(PROJECT_SAMPLE_RATE * 0.25);
    const totalFrames = segFrames * 3;

    // Grabar pista 1 (440 Hz) y pista 2 (900 Hz) completas
    mt44.setTrackMode(1, 'rec');
    mt44.setTrackMode(2, 'rec');
    mt44.pressRecord();
    mt44.processBlock(
      [
        makeSine(totalFrames, 440, NOMINAL_0VU_INTERNAL),
        makeSine(totalFrames, 900, NOMINAL_0VU_INTERNAL),
        null,
        null,
      ],
      totalFrames
    );
    mt44.pressStop();

    // Reproducir desde inicio, hacer punch-in solo en pista 1 en el tramo medio (2200 Hz) y punch-out
    mt44.seekToMeters(0);
    mt44.setTrackMode(1, 'play');
    mt44.setTrackMode(2, 'play');
    mt44.pressPlay();

    // Tramo 1: PLAY normal
    mt44.processBlock([null, null, null, null], segFrames);

    // Tramo 2: PUNCH-IN en caliente sobre pista 1
    expect(mt44.setTrackMode(1, 'rec')).toBe(true);
    expect(mt44.getSnapshot().transport.state).toBe('RECORD');
    expect(mt44.getSnapshot().tracks[0].isRecordingNow).toBe(true);
    expect(mt44.getSnapshot().tracks[1].isRecordingNow).toBe(false);
    mt44.processBlock([makeSine(segFrames, 2200, NOMINAL_0VU_INTERNAL), null, null, null], segFrames);

    // Tramo 3: PUNCH-OUT en caliente sobre pista 1 -> vuelve a PLAY
    expect(mt44.setTrackMode(1, 'play')).toBe(true);
    expect(mt44.getSnapshot().transport.state).toBe('PLAY');
    mt44.processBlock([null, null, null, null], segFrames);
    mt44.pressStop();

    // Verificar resultado en reproducción completa
    mt44.seekToMeters(0);
    mt44.pressPlay();
    const pb = mt44.processBlock([null, null, null, null], totalFrames);
    mt44.pressStop();

    const t1Seg1 = pb.lineOut[0].subarray(0, segFrames);
    const t1Seg2 = pb.lineOut[0].subarray(segFrames, segFrames * 2);
    const t1Seg3 = pb.lineOut[0].subarray(segFrames * 2, totalFrames);
    const t2Seg2 = pb.lineOut[1].subarray(segFrames, segFrames * 2);

    expect(estimateFrequencyZeroCrossing(t1Seg1)).toBeCloseTo(440, -1);
    expect(estimateFrequencyZeroCrossing(t1Seg2)).toBeCloseTo(2200, -2);
    expect(estimateFrequencyZeroCrossing(t1Seg3)).toBeCloseTo(440, -1);
    // Pista 2 intacta durante todo el punch-in de pista 1
    expect(estimateFrequencyZeroCrossing(t2Seg2)).toBeCloseTo(900, -1);
  });

  it('10. PITCH ±10 % modifica tono y duración; bloqueado en grabación STEREO CASSETTE y activo en reproducción y 4-TRACK', () => {
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.4);
    const sine1k = makeSine(frames, 1000, NOMINAL_0VU_INTERNAL);

    // A. En 4-TRACK: grabar a pitch 0 % y reproducir a +10 % -> frecuencia ~1100 Hz y avance de cinta +10 %
    const mt4Track = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, hasReflectiveFoil: true });
    mt4Track.setTrackMode(1, 'rec');
    mt4Track.setPitchFraction(0);
    mt4Track.pressRecord();
    mt4Track.processBlock([sine1k, null, null, null], frames);
    const recordedMetersNormal = mt4Track.transport.getPositionMeters();
    mt4Track.pressStop();

    mt4Track.seekToMeters(0);
    mt4Track.setTrackMode(1, 'play');
    mt4Track.setPitchFraction(0.10);
    mt4Track.pressPlay();
    const pbFast = mt4Track.processBlock([null, null, null, null], Math.floor(frames * 0.85));
    const traveledFastMeters = mt4Track.transport.getPositionMeters();
    mt4Track.pressStop();

    const fastFreq = estimateFrequencyZeroCrossing(pbFast.lineOut[0]);
    expect(fastFreq).toBeGreaterThan(1090);
    expect(fastFreq).toBeLessThan(1110);
    // En 0.85x del tiempo a 1.10x de velocidad recorre ~0.935x de la longitud grabada
    expect(traveledFastMeters / recordedMetersNormal).toBeCloseTo(0.85 * 1.1, 2);

    // B. En 4-TRACK: grabar a +10 % pitch sí funciona -> al reproducir a 0 % suena ~909 Hz
    const mt4RecPitch = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, hasReflectiveFoil: true });
    mt4RecPitch.setTrackMode(1, 'rec');
    mt4RecPitch.setPitchFraction(0.10);
    mt4RecPitch.pressRecord();
    expect(mt4RecPitch.getSnapshot().transport.pitchLockedByStereoRecord).toBe(false);
    expect(mt4RecPitch.getSnapshot().transport.effectivePitchFraction).toBeCloseTo(0.10, 4);
    mt4RecPitch.processBlock([sine1k, null, null, null], frames);
    mt4RecPitch.pressStop();

    mt4RecPitch.seekToMeters(0);
    mt4RecPitch.setTrackMode(1, 'play');
    mt4RecPitch.setPitchFraction(0);
    mt4RecPitch.pressPlay();
    const pbSlowed = mt4RecPitch.processBlock([null, null, null, null], frames);
    mt4RecPitch.pressStop();
    const slowedFreq = estimateFrequencyZeroCrossing(pbSlowed.lineOut[0]);
    expect(slowedFreq).toBeGreaterThan(900);
    expect(slowedFreq).toBeLessThan(918);

    // C. En STEREO CASSETTE (sin lámina reflectante): PITCH bloqueado durante grabación, activo en reproducción
    const mtStereo = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, hasReflectiveFoil: false });
    mtStereo.setTrackMode(1, 'rec');
    mtStereo.setPitchFraction(0.10);
    mtStereo.pressRecord();
    expect(mtStereo.getSnapshot().transport.pitchLockedByStereoRecord).toBe(true);
    expect(mtStereo.getSnapshot().transport.effectivePitchFraction).toBe(0);
    mtStereo.processBlock([sine1k, null, null, null], frames);
    mtStereo.pressStop();

    // Reproducido a 0 % debe mantener 1000 Hz (prueba física de que el pitch estuvo deshabilitado al grabar)
    mtStereo.seekToMeters(0);
    mtStereo.setTrackMode(1, 'play');
    mtStereo.setPitchFraction(0);
    mtStereo.pressPlay();
    const pbStereoNormal = mtStereo.processBlock([null, null, null, null], frames);
    mtStereo.pressStop();
    expect(estimateFrequencyZeroCrossing(pbStereoNormal.lineOut[0])).toBeCloseTo(1000, -1);

    // Reproducido en STEREO CASSETTE a +10 % SÍ debe cambiar tono (~1100 Hz)
    mtStereo.seekToMeters(0);
    mtStereo.setPitchFraction(0.10);
    mtStereo.pressPlay();
    expect(mtStereo.getSnapshot().transport.pitchLockedByStereoRecord).toBe(false);
    expect(mtStereo.getSnapshot().transport.effectivePitchFraction).toBeCloseTo(0.10, 4);
    const pbStereoFast = mtStereo.processBlock([null, null, null, null], Math.floor(frames * 0.85));
    mtStereo.pressStop();
    const stereoFastFreq = estimateFrequencyZeroCrossing(pbStereoFast.lineOut[0]);
    expect(stereoFastFreq).toBeGreaterThan(1090);
    expect(stereoFastFreq).toBeLessThan(1110);
  });

  it('11. Wow & Flutter medible (~0.06 % WRMS) y degradación acumulativa en múltiples generaciones', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mt44.pressPlay();
    const nominalV = mt44.transport.getNominalSpeedMetersPerSec();

    // Medir desviación RMS de velocidad durante 4 segundos de avance (200 pasos de 20 ms)
    let sumSqDev = 0;
    const steps = 200;
    for (let i = 0; i < steps; i++) {
      const { snapshot } = mt44.transport.step(0.02);
      const dev = (snapshot.linearVelocityMetersPerSec - nominalV) / nominalV;
      sumSqDev += dev * dev;
    }
    const wrmsPercent = Math.sqrt(sumSqDev / steps) * 100;
    expect(wrmsPercent).toBeGreaterThan(0.04);
    expect(wrmsPercent).toBeLessThan(0.085);

    // Degradación acumulativa en 3 generaciones sucesivas (12 kHz + piso de ruido)
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.35);
    const source12k = makeSine(frames, 12000, NOMINAL_0VU_INTERNAL * 0.5);
    const gen1 = recordAndPlayTrack1(new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE }), source12k);
    const gen2 = recordAndPlayTrack1(new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE }), gen1);
    const gen3 = recordAndPlayTrack1(new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE }), gen2);

    const lvl1 = measureToneComponentRms(gen1, 12000);
    const lvl2 = measureToneComponentRms(gen2, 12000);
    const lvl3 = measureToneComponentRms(gen3, 12000);
    expect(lvl2).toBeLessThan(lvl1);
    expect(lvl3).toBeLessThan(lvl2);
  });

  it('12. Transporte CM270A: REC/PAUSE, contador mecánico relativo RESET, ZERO STOP, ZERO PLAY y rebobinado C-60 (~90 s)', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, lengthCode: 'C-60' });

    // REC/PAUSE requiere al menos una pista armada
    expect(mt44.pressRecordPause()).toBe(false);
    mt44.setTrackMode(1, 'rec');
    expect(mt44.pressRecordPause()).toBe(true);
    expect(mt44.getSnapshot().transport.state).toBe('RECORD_PAUSE');

    // Reanudar con PLAY inicia grabación desde REC/PAUSE
    mt44.pressPlay();
    expect(mt44.getSnapshot().transport.state).toBe('RECORD');
    mt44.pressStop();

    // Contador mecánico relativo y RESET
    mt44.seekToMeters(5.0);
    mt44.resetMechanicalCounter();
    expect(mt44.getSnapshot().transport.mechanicalCounter).toBe(0);

    mt44.seekToMeters(12.0);
    expect(mt44.getSnapshot().transport.mechanicalCounter).toBeGreaterThan(0);

    // ZERO STOP: regresa a 5.0 m y se detiene
    mt44.pressZeroStop();
    expect(mt44.getSnapshot().transport.state).toBe('ZERO_RETURN');
    for (let i = 0; i < 400; i++) {
      mt44.transport.step(0.05);
      if (mt44.getSnapshot().transport.state === 'STOP') break;
    }
    expect(mt44.getSnapshot().transport.state).toBe('STOP');
    expect(mt44.getSnapshot().transport.positionMeters).toBeCloseTo(5.0, 2);
    expect(mt44.getSnapshot().transport.mechanicalCounter).toBe(0);

    // ZERO PLAY: desde 10.0 m regresa a 5.0 m y arranca automáticamente en PLAY
    mt44.seekToMeters(10.0);
    mt44.pressZeroPlay();
    for (let i = 0; i < 400; i++) {
      mt44.transport.step(0.05);
      if (mt44.getSnapshot().transport.state === 'PLAY') break;
    }
    expect(mt44.getSnapshot().transport.state).toBe('PLAY');
    expect(mt44.getSnapshot().transport.positionMeters).toBeCloseTo(5.0, 1);
    mt44.pressStop();

    // Rebobinado C-60 completo (85.5 m) ≈ 90 segundos (especificación VERIFIED)
    mt44.seekToMeters(mt44.transport.getTotalLengthMeters());
    mt44.pressRewind();
    let elapsedRewSeconds = 0;
    const stepDt = 0.05;
    while (mt44.getSnapshot().transport.state !== 'STOP' && elapsedRewSeconds < 180) {
      mt44.transport.step(stepDt);
      elapsedRewSeconds += stepDt;
    }
    expect(mt44.getSnapshot().transport.positionMeters).toBeCloseTo(0, 2);
    expect(elapsedRewSeconds).toBeGreaterThan(85);
    expect(elapsedRewSeconds).toBeLessThan(95);
  });

  it('13. Sensor óptico alterna STEREO CASSETTE (2 pistas) y 4-TRACK (4 pistas) y medidores LED rápidos respetan escala verde/roja', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, hasReflectiveFoil: true });
    expect(mt44.getOpticalSensorState().detectedFormat).toBe('four-track');
    expect(mt44.getOpticalSensorState().activeTrackCount).toBe(4);
    expect(mt44.setTrackMode(3, 'rec')).toBe(true);
    expect(mt44.setTrackMode(4, 'rec')).toBe(true);

    // Cambiar a cassette convencional sin lámina reflectante -> bloquea y desarma pistas 3 y 4
    mt44.setCassetteReflectiveFoil(false);
    expect(mt44.getOpticalSensorState().detectedFormat).toBe('stereo-cassette');
    expect(mt44.getOpticalSensorState().activeTrackCount).toBe(2);
    expect(mt44.getTrackMode(3)).toBe('play');
    expect(mt44.getTrackMode(4)).toBe('play');
    expect(mt44.setTrackMode(3, 'rec')).toBe(false);
    expect(mt44.setTrackMode(4, 'rec')).toBe(false);

    // Medidor LED rápido: señal a -6 dB ilumina solo zona verde (-20..-3 dB), NO zona roja
    mt44.setTrackMode(1, 'rec');
    const shortBurstFrames = Math.floor(PROJECT_SAMPLE_RATE * 0.015); // 15 ms (muy corto para VU, rápido para LED)
    const burstMinus6 = makeSine(shortBurstFrames, 1000, NOMINAL_0VU_INTERNAL * 0.5);
    const outGreen = mt44.processBlock([burstMinus6, null, null, null], shortBurstFrames);
    const meterGreen = outGreen.snapshot.meters[0];
    expect(meterGreen.inRedZone).toBe(false);
    expect(meterGreen.segments.some((s) => s.color === 'green' && s.lit)).toBe(true);
    expect(meterGreen.segments.some((s) => s.color === 'red' && s.lit)).toBe(false);

    // Señal a +3 dB ilumina zona roja (0..+6 dB)
    const burstPlus3 = makeSine(shortBurstFrames, 1000, NOMINAL_0VU_INTERNAL * 1.45);
    const outRed = mt44.processBlock([burstPlus3, null, null, null], shortBurstFrames);
    const meterRed = outRed.snapshot.meters[0];
    expect(meterRed.inRedZone).toBe(true);
    expect(meterRed.segments.some((s) => s.color === 'red' && s.lit)).toBe(true);
  });

  it('14. Persistencia modular (CaseSession + machineExtensions) conserva formato, Dolby por pista y regiones sin acoplar a Tascam244Session', () => {
    const mt44 = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mt44.setTrackDolbyMode(1, 'dolby-c');
    mt44.setTrackDolbyMode(2, 'dolby-b');
    mt44.setTrackDolbyMode(3, 'off');
    mt44.setTrackDolbyMode(4, 'dolby-c');
    mt44.setTrackRecLevel(2, 0.85);
    mt44.setPitchFraction(-0.06);
    mt44.transport.setZeroReturnMode('play');

    // Grabar una región en pista 1 con Dolby C para verificar preservación de metadatos nrMode
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.15);
    mt44.setTrackMode(1, 'rec');
    mt44.pressRecord();
    mt44.processBlock([makeSine(frames, 1000, NOMINAL_0VU_INTERNAL), null, null, null], frames);
    mt44.pressStop();

    const baseSession: CaseSession = createInitialSessionForMachine({
      id: 'sess-mt44-stage2',
      cassetteId: 'cass-mt44-1',
    });
    const ext = createDefaultYamahaMt44SystemSessionExtension();
    ext.mt44 = mt44.exportSessionState();

    const enriched = setMachineSessionExtension(baseSession, 'yamaha-mt44', ext);
    const serialized = JSON.parse(JSON.stringify(enriched)) as CaseSession;
    const restoredSession = normalizeLoadedSession(serialized);

    const restoredExt = getMachineSessionExtension(restoredSession, 'yamaha-mt44');
    expect(restoredExt).toBeDefined();
    expect(restoredExt?.mt44.zeroReturnMode).toBe('play');
    expect(restoredExt?.mt44.requestedPitchFraction).toBeCloseTo(-0.06, 4);
    expect(restoredExt?.mt44.tracks[0].dolbyMode).toBe('dolby-c');
    expect(restoredExt?.mt44.tracks[1].dolbyMode).toBe('dolby-b');
    expect(restoredExt?.mt44.tracks[1].recLevel).toBeCloseTo(0.85, 4);
    expect(restoredExt?.mt44.tracks[0].recordedRegions.length).toBeGreaterThan(0);
    expect(restoredExt?.mt44.tracks[0].recordedRegions[0].nrMode).toBe('dolby-c');

    // Restaurar estado en una nueva instancia de Mt44RecorderUnit
    const mt44Rehydrated = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mt44Rehydrated.restoreSessionState(restoredExt!.mt44);
    expect(mt44Rehydrated.getTrackDolbyMode(1)).toBe('dolby-c');
    expect(mt44Rehydrated.getTrackDolbyMode(2)).toBe('dolby-b');
    expect(mt44Rehydrated.transport.getZeroReturnMode()).toBe('play');
    expect(mt44Rehydrated.transport.getRequestedPitchFraction()).toBeCloseTo(-0.06, 4);
    expect(mt44Rehydrated.getTrackRecordedRegions(1)[0].nrMode).toBe('dolby-c');
  });

  it('15. Integra perfil de formulación (Type I/II/IV), envejecimiento (coercivityRetention) y defectos físicos (TapeDefect) en el motor MT44', () => {
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.35);
    const tone12k = makeSine(frames, 12000, NOMINAL_0VU_INTERNAL * 0.45);
    const tone1k = makeSine(frames, 1000, NOMINAL_0VU_INTERNAL * 0.6);

    // 1) Formulación Type I (sony-chf) pierde más HF que Type II (tdk-sa) sobre cabezal 70 µs
    const mtTypeI = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mtTypeI.setCassetteProfile('sony-chf', 0.5, 1.0, []);
    const outTypeI = recordAndPlayTrack1(mtTypeI, tone12k);

    const mtTypeII = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mtTypeII.setCassetteProfile('tdk-sa', 0.5, 1.0, []);
    const outTypeII = recordAndPlayTrack1(mtTypeII, tone12k);

    expect(measureToneComponentRms(outTypeI, 12000)).toBeLessThan(
      measureToneComponentRms(outTypeII, 12000) * 0.9
    );

    // 2) Envejecimiento (coercivityRetention = 0.45) atenúa la salida frente a cinta sana (1.0)
    const mtHealthy = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mtHealthy.setCassetteProfile('tdk-sa', 0.5, 1.0, []);
    const outHealthy = recordAndPlayTrack1(mtHealthy, tone1k);

    const mtAged = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mtAged.setCassetteProfile('tdk-sa', 0.5, 0.45, []);
    const outAged = recordAndPlayTrack1(mtAged, tone1k);

    expect(measureToneComponentRms(outAged, 1000)).toBeLessThan(
      measureToneComponentRms(outHealthy, 1000) * 0.72
    );

    // 3) Defecto físico (pérdida severa en 0.004m..0.014m sobre pista 1) produce caída localizada durante reproducción
    const mtDefect = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE });
    mtDefect.setCassetteProfile('tdk-sa', 0.5, 1.0, [
      {
        id: 'def-drop-1',
        type: 'severe-loss',
        position: 0.004,
        length: 0.01,
        severity: 0.95,
        affectedTracks: [1],
      },
    ]);
    const outDefect = recordAndPlayTrack1(mtDefect, tone1k);
    const cleanRegionRms = measureRms(outHealthy, 0.35, 0.75);
    const defectRegionRms = measureRms(outDefect, 0.35, 0.75);
    expect(defectRegionRms).toBeLessThan(cleanRegionRms * 0.5);
  });
});
