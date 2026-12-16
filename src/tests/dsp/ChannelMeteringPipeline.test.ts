import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import {
  ChannelMeterAccumulator,
  METER_CALIBRATION,
  vuRatioToRmsDbfs,
  vuRatioToVuDb,
  zeroVuRelativePeakToDbfs,
} from '../../dsp/metering/ChannelMeter';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { ChannelMixerState } from '../../session/Session';
import { vuLinearToNeedleAngle } from '../../ui/meters/VuMeter';

function makeChan(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'off',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
    ...overrides,
  };
}

function makeSine(length: number, sampleRate: number, freqHz: number, amplitude: number): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    buf[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return buf;
}

describe('Etapa de medición: 3 medidores independientes, calibración VU/dBFS/Peak y corrección de aguja', () => {
  it('1. Calibración de escala de VuMeter y diferenciación exacta entre dBFS, VU (~300 ms) y Peak', () => {
    // Escala angular de la aguja alineada con marcas impresas del VU
    expect(vuLinearToNeedleAngle(0)).toBe(-45);
    expect(vuLinearToNeedleAngle(Math.pow(10, -20 / 20))).toBeCloseTo(-42, 3); // -20 VU
    expect(vuLinearToNeedleAngle(Math.pow(10, -10 / 20))).toBeCloseTo(-24, 3); // -10 VU
    expect(vuLinearToNeedleAngle(Math.pow(10, -5 / 20))).toBeCloseTo(-8, 3); // -5 VU
    expect(vuLinearToNeedleAngle(Math.pow(10, -3 / 20))).toBeCloseTo(6, 3); // -3 VU
    expect(vuLinearToNeedleAngle(1.0)).toBeCloseTo(18, 3); // 0 VU
    expect(vuLinearToNeedleAngle(Math.pow(10, 3 / 20))).toBeCloseTo(36, 3); // +3 VU
    expect(vuLinearToNeedleAngle(Math.pow(10, 6 / 20))).toBeCloseTo(44, 3); // +6 VU tope

    // No confundir 0 VU con 0 dBFS: tono senoidal 0 VU (pico 0.1 interno -> -20 dBFS pico / -23.01 dBFS RMS)
    const sr = PROJECT_SAMPLE_RATE;
    const acc = new ChannelMeterAccumulator(sr);
    const len = Math.round(sr * 0.45); // 450 ms (> 300 ms de integración VU)
    for (let i = 0; i < len; i++) {
      const s = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 1000 * i) / sr);
      acc.processSample(s, false);
    }

    expect(acc.getVuLevel()).toBeCloseTo(1.0, 2);
    expect(vuRatioToVuDb(acc.getVuLevel())).toBeCloseTo(0.0, 1);
    expect(zeroVuRelativePeakToDbfs(acc.getPeakLevel())).toBeCloseTo(
      METER_CALIBRATION.zeroVuDbfsPeakReference,
      1
    );
    expect(vuRatioToRmsDbfs(acc.getVuLevel())).toBeCloseTo(
      METER_CALIBRATION.zeroVuDbfsRmsReference,
      1
    );
    expect(acc.isClipping()).toBe(false);

    // Transitorio breve (12 ms): el pico captura 100 % mientras el VU ~300 ms responde parcialmente
    const accBurst = new ChannelMeterAccumulator(sr);
    const burstSamples = Math.round(sr * 0.012);
    for (let i = 0; i < burstSamples; i++) {
      const s = NOMINAL_0VU_INTERNAL * 2.0 * Math.sin((2 * Math.PI * 1000 * i) / sr); // +6 VU pico
      accBurst.processSample(s, false);
    }
    expect(accBurst.getPeakLevel()).toBeCloseTo(2.0, 1);
    expect(accBurst.getInstantLevel()).toBeGreaterThan(1.7);
    expect(accBurst.getVuLevel()).toBeLessThan(1.0);
    expect(accBurst.getVuLevel()).toBeGreaterThan(0.5);
  });

  it('2. Regresión de aguja CH 1: en STOP o con Fader en 0, la saturación en entrada mueve proporcionalmente INPUT y la aguja (nunca congelada en 0)', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
    const tape = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
    const transport = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
    const kernel = new Tascam244DspKernel(sr, tape, transport, TASCAM_244_HARDWARE_CONFIG);

    // Escenario exacto del bug: transporte en STOP, CH 1 en MIC/LINE con fader en 0 y TRIM empujado a saturación
    kernel.setChannelState(
      0,
      makeChan(1, { inputSelect: 'mic-line', trimDb: 24, fader: 0, busLAssign: 1 }),
      true
    );
    kernel.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    kernel.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
    kernel.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);

    const n = Math.round(sr * 0.35);
    const hotAdc = makeSine(n, sr, 440, 0.9); // +24 dB Trim -> +23 dB sobre 0 VU -> enciende OL +22 dB
    const zero = new Float32Array(n);

    renderKernelOffline({
      kernel,
      totalSamples: n,
      blockSize: 256,
      inputs: [hotAdc, zero, zero, zero],
    });

    const snap = kernel.getTelemetrySnapshot();
    // Antes del fix: channelOverloadLeds[0] era true pero trackLevels[0] quedaba en 0
    expect(snap.channelOverloadLeds[0]).toBe(true);
    expect(snap.channelMeters[0].input.clip).toBe(true);
    expect(snap.channelMeters[0].input.vu).toBeGreaterThan(5.0);
    expect(snap.trackLevels[0]).toBeCloseTo(snap.channelMeters[0].input.vu, 5);
    expect(vuLinearToNeedleAngle(snap.trackLevels[0])).toBeGreaterThan(36); // Aguja deflexionada más allá de +3 VU

    // Mientras tanto RECORD y TAPE PLAYBACK permanecen en 0 (independencia real)
    expect(snap.channelMeters[0].record.vu).toBe(0);
    expect(snap.channelMeters[0].tapePlayback.vu).toBe(0);

    // WorkletProcessorCore también emite telemetría en STOP cuando hay señal INPUT (sin suprimirla por ser estado estacionario)
    const outbound: WorkletOutboundMessage[] = [];
    const core = new WorkletProcessorCore(sr, (msg) => outbound.push(msg));
    core.handleMessage({
      type: 'channel',
      index: 0,
      params: makeChan(1, { inputSelect: 'mic-line', trimDb: 20, fader: 0 }),
      immediate: true,
    });
    const outL = new Float32Array(512);
    const outR = new Float32Array(512);
    const stopIn = makeSine(512, sr, 440, 0.5);
    for (let b = 0; b < 8; b++) {
      core.process([stopIn, zero, zero, zero], outL, outR, 512);
    }
    const telMsgs = outbound.filter((m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry');
    expect(telMsgs.length).toBeGreaterThan(0);
    const lastTel = telMsgs[telMsgs.length - 1].telemetry;
    expect(lastTel.channelMeters[0].input.vu).toBeGreaterThan(0.5);
    expect(lastTel.channelMeters[0].record.vu).toBe(0);
  });

  it('3. Respuesta proporcional ante señal silenciosa, baja, nominal (0 VU), elevada (+6 VU), cercana a clip, clipping real y variable', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
    const zero = new Float32Array(Math.round(sr * 0.4));

    const runLevel = (adcAmp: number, trimDb = 0) => {
      const tape = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
      const k = new Tascam244DspKernel(sr, tape, tr, TASCAM_244_HARDWARE_CONFIG);
      k.setChannelState(0, makeChan(1, { inputSelect: 'mic-line', trimDb, fader: 0.7 }), true);
      const sig = adcAmp > 0 ? makeSine(zero.length, sr, 1000, adcAmp) : zero;
      renderKernelOffline({ kernel: k, totalSamples: zero.length, blockSize: 256, inputs: [sig, zero, zero, zero] });
      return k.getTelemetrySnapshot().channelMeters[0].input;
    };

    const silent = runLevel(0, 0);
    const low = runLevel(0.1, 0); // -20 VU
    const nominal = runLevel(1.0, 0); // 0 VU
    const elevated = runLevel(0.5, 12); // ~ +6 VU (0.5 * 3.98 = 1.99x)
    const nearClip = runLevel(0.9, 19.5); // ~ +18.6 VU (debajo de OL +22 dB y 0 dBFS=1.0)
    const realClip = runLevel(0.95, 24); // > +22 dB OL y > 0 dBFS

    expect(silent.vu).toBeLessThan(0.0005); // Piso de ruido estimado del preamp (~ -76 dB ref 0 VU)
    expect(silent.peak).toBeLessThan(0.002);
    expect(silent.clip).toBe(false);

    expect(low.vu).toBeCloseTo(0.1, 2); // -20 VU
    expect(low.clip).toBe(false);

    expect(nominal.vu).toBeCloseTo(1.0, 2); // 0 VU
    expect(nominal.peak).toBeCloseTo(1.0, 1);
    expect(nominal.clip).toBe(false);

    expect(elevated.vu).toBeGreaterThan(nominal.vu * 1.8);
    expect(elevated.vu).toBeLessThan(nominal.vu * 2.2);
    expect(elevated.clip).toBe(false);

    expect(nearClip.vu).toBeGreaterThan(7.5);
    expect(nearClip.vu).toBeLessThan(9.5);
    expect(nearClip.clip).toBe(false);

    expect(realClip.vu).toBeGreaterThan(10);
    expect(realClip.clip).toBe(true);

    // Señal variable: instante y VU siguen la subida y posterior caída
    const tapeV = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
    const trV = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
    const kV = new Tascam244DspKernel(sr, tapeV, trV, TASCAM_244_HARDWARE_CONFIG);
    kV.setChannelState(0, makeChan(1, { inputSelect: 'line' }), true);
    const blockLen = Math.round(sr * 0.25);
    const loudBlock = makeSine(blockLen, sr, 440, 1.0);
    const quietBlock = makeSine(blockLen, sr, 440, 0.05);
    const zeroBlock = new Float32Array(blockLen);
    renderKernelOffline({ kernel: kV, totalSamples: blockLen, blockSize: 256, inputs: [loudBlock, zeroBlock, zeroBlock, zeroBlock] });
    const afterLoud = kV.getTelemetrySnapshot().channelMeters[0].input.vu;
    renderKernelOffline({ kernel: kV, totalSamples: blockLen, blockSize: 256, inputs: [quietBlock, zeroBlock, zeroBlock, zeroBlock] });
    const afterQuiet = kV.getTelemetrySnapshot().channelMeters[0].input.vu;
    expect(afterLoud).toBeGreaterThan(0.9);
    expect(afterQuiet).toBeLessThan(0.25);
  });

  it('4. Aislamiento entre los 4 canales y total independencia entre INPUT, RECORD y TAPE PLAYBACK', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
    const tape = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
    const tr = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
    const k = new Tascam244DspKernel(sr, tape, tr, TASCAM_244_HARDWARE_CONFIG);

    k.setDbxEnabled(false);
    k.setRecordingMode('sync');
    k.setMasterFader(0.7, true);
    k.setAvailablePhysicalInputs(4);

    // CH 1: MIC/LINE con señal fuerte, ruteado CRUZADO a PISTA 2 vía BUS R -> P2 (no graba Pista 1)
    // CH 2: TAPE con reproducción (y Pista 4 tiene audio grabado)
    // CH 3: LINE débil sin asignar a grabación
    // CH 4: TAPE silente en entrada física pero con audio pregrabado en Pista 4
    const n = Math.round(sr * 0.4);
    for (let i = 0; i < n * 2; i++) {
      tape.writeSample(3, i, NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 315 * i) / sr));
    }

    k.setChannelState(
      0,
      makeChan(1, {
        inputSelect: 'mic-line',
        trimDb: 6,
        eqMidHighFreqHz: 3000,
        eqMidHighGainDb: 8,
        fader: 0.7,
        pan: 1, // Todo a BUS R -> Pista 2
        busRAssign: 2,
      }),
      true
    );
    k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    k.setChannelState(2, makeChan(3, { inputSelect: 'line', fader: 0.7 }), true);
    k.setChannelState(3, makeChan(4, { inputSelect: 'tape', fader: 0.7 }), true);

    const in1 = makeSine(n, sr, 3000, 0.5);
    const in2 = new Float32Array(n);
    const in3 = makeSine(n, sr, 500, 0.12);
    const in4 = makeSine(n, sr, 700, 0.9); // Modo TAPE: no debe aparecer en INPUT de CH 4

    tr.pressRecord();
    renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [in1, in2, in3, in4] });

    const snap = k.getTelemetrySnapshot();

    // Aislamiento entre canales
    expect(snap.channelMeters[0].input.vu).toBeGreaterThan(0.8);
    expect(snap.channelMeters[1].input.vu).toBe(0);
    expect(snap.channelMeters[2].input.vu).toBeCloseTo(0.12, 1);
    // CH 4 está en TAPE: su INPUT no debe mostrar audio físico ni reproducir cinta
    expect(snap.channelMeters[3].input.vu).toBe(0);

    // Independencia INPUT vs RECORD (EQ +8 dB @ 3 kHz + routing BUS R -> Pista 2)
    expect(snap.channelMeters[0].record.vu).toBe(0); // CH 1 ruteado a P2, Pista 1 no escribe
    expect(snap.channelMeters[1].record.vu).toBeGreaterThan(0.5); // Pista 2 sí recibe escritura aunque CH2 input sea 0
    expect(snap.channelMeters[2].record.vu).toBe(0); // CH 3 no está armado

    // TAPE PLAYBACK en Pista 4 activa durante SYNC overdub mientras Pista 2 graba (2-head deck mutea repro en Pista 2)
    expect(snap.channelMeters[3].tapePlayback.vu).toBeGreaterThan(0.7);
    expect(snap.channelMeters[1].tapePlayback.instant).toBe(0);
    expect(snap.channelMeters[1].tapePlayback.vu).toBeLessThan(0.001); // < -60 dB VU (decaimiento tras spinup STARTING)
    expect(snap.channelMeters[0].tapePlayback.vu).toBeLessThan(0.002); // < -54 dB VU (pista virgen: solo ruido/crosstalk sub-umbral)
  });

  it('5. Ciclo completo grabación → reproducción en CATSAM 244 (DBX II / 4 CH REC / Paramétrico) y CATE 144 (Dolby B / Baxandall / 2 pistas SYNC)', () => {
    for (const model of [TASCAM_244_HARDWARE_CONFIG, TEAC_144_HARDWARE_CONFIG]) {
      const sr = PROJECT_SAMPLE_RATE;
      const lenMeters = getCassettePhysicalLengthMetersForFormat(
        model.cassette.defaultLengthCode,
        model.cassette.defaultFormatSpec
      );
      const tape = new SparseTapeMedium(lenMeters, model.tapeSpeed.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(lenMeters, model.transport, model.cassette.defaultFormatSpec);
      const k = new Tascam244DspKernel(sr, tape, tr, model);

      const is144 = model.identity.machineId === 'teac-144';
      expect(k.isDolbyBEnabled()).toBe(is144);
      expect(k.isDbxEnabled()).toBe(!is144);

      k.setRecordingMode('sync');
      k.setMasterFader(0.7, true);
      k.setAvailablePhysicalInputs(2);

      // Grabar tono nominal 0 VU en Pista 1 vía BUS L
      k.setChannelState(
        0,
        makeChan(1, {
          inputSelect: 'mic-line',
          trimDb: 0,
          eqLowMidFreqHz: is144 ? 100 : 250,
          eqMidHighFreqHz: is144 ? 10000 : 3000,
          fader: 0.7,
          pan: -1,
          busLAssign: 1,
        }),
        true
      );
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);

      const n = Math.round(sr * 0.45);
      const recTone = makeSine(n, sr, 120, 0.5); // -6 VU @ 120 Hz (dentro de banda paramétrica 244 y shelf Baxandall 144)
      const zero = new Float32Array(n);

      tr.pressRecord();
      renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [recTone, zero, zero, zero] });

      const recSnap = k.getTelemetrySnapshot();
      expect(recSnap.channelMeters[0].input.vu).toBeCloseTo(0.5, 1);
      expect(recSnap.channelMeters[0].record.vu).toBeGreaterThan(0.3);
      expect(recSnap.channelMeters[0].tapePlayback.instant).toBe(0);
      expect(recSnap.channelMeters[0].tapePlayback.vu).toBeLessThan(0.001); // < -60 dB VU (repro muteado en cabezal 2-head durante RECORD)

      // Verificar que al cambiar EQ el nivel RECORD cambia mientras INPUT permanece constante
      const baseRecVu = recSnap.channelMeters[0].record.vu;
      const eqBoostState = makeChan(1, {
        inputSelect: 'mic-line',
        trimDb: 0,
        eqLowMidFreqHz: is144 ? 100 : 120,
        eqLowMidGainDb: 8,
        eqMidHighFreqHz: is144 ? 10000 : 3000,
        fader: 0.7,
        pan: -1,
        busLAssign: 1,
      });
      k.setChannelState(0, eqBoostState, true);
      renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [recTone, zero, zero, zero] });
      const boostedSnap = k.getTelemetrySnapshot();
      expect(boostedSnap.channelMeters[0].input.vu).toBeCloseTo(recSnap.channelMeters[0].input.vu, 2);
      expect(boostedSnap.channelMeters[0].record.vu).toBeGreaterThan(baseRecVu * 1.15);

      // Rebobinar al principio y reproducir en modo TAPE
      tr.pressStop();
      tr.restoreSnapshot({ ...tr.getSnapshot(), state: 'STOP', positionMeters: 0 });
      k.resetAllDspStates();
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0.7 }), true);

      tr.pressPlay();
      renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [zero, zero, zero, zero] });
      const pbSnap = k.getTelemetrySnapshot();

      expect(pbSnap.channelMeters[0].input.vu).toBe(0);
      expect(pbSnap.channelMeters[0].record.vu).toBe(0);
      expect(pbSnap.channelMeters[0].tapePlayback.vu).toBeGreaterThan(0.4);

      // Diferencia OL Preamp entre modelos: TASCAM 244 enciende OL a >= +22 dB; TEAC 144 carece de LED OL por canal
      tr.pressStop();
      k.resetAllDspStates();
      k.setChannelState(1, makeChan(2, { inputSelect: 'mic-line', trimDb: 21 }), true);
      const hot21 = makeSine(Math.round(sr * 0.1), sr, 1000, 1.0);
      renderKernelOffline({
        kernel: k,
        totalSamples: hot21.length,
        blockSize: 256,
        inputs: [new Float32Array(hot21.length), hot21, new Float32Array(hot21.length), new Float32Array(hot21.length)],
      });
      const olSnap = k.getTelemetrySnapshot();
      expect(olSnap.channelOverloadLeds[1]).toBe(false); // +21 dB debajo de OL +22 dB del 244 y 144 sin LED OL
      expect(olSnap.channelMeters[1].input.clip).toBe(olSnap.channelMeters[1].input.peak >= 10);

      k.setChannelState(1, makeChan(2, { inputSelect: 'mic-line', trimDb: 24 }), true);
      renderKernelOffline({
        kernel: k,
        totalSamples: hot21.length,
        blockSize: 256,
        inputs: [new Float32Array(hot21.length), hot21, new Float32Array(hot21.length), new Float32Array(hot21.length)],
      });
      const olHotSnap = k.getTelemetrySnapshot();
      expect(olHotSnap.channelOverloadLeds[1]).toBe(!is144);
    }

    // Diferencia específica CATSAM 244: 4 CH REC graba 4 pistas simultáneas independientes en RECORD
    const sr = PROJECT_SAMPLE_RATE;
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
    const tape244 = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
    const tr244 = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
    const k244 = new Tascam244DspKernel(sr, tape244, tr244, TASCAM_244_HARDWARE_CONFIG);
    k244.setRecordingMode('four-channel');
    k244.setAvailablePhysicalInputs(4);
    for (let ch = 0; ch < 4; ch++) {
      k244.setChannelState(ch, makeChan((ch + 1) as 1 | 2 | 3 | 4, { inputSelect: 'line', fader: 0.7 }), true);
    }
    const n = Math.round(sr * 0.35);
    const inputs4: [Float32Array, Float32Array, Float32Array, Float32Array] = [
      makeSine(n, sr, 250, 0.25),
      makeSine(n, sr, 500, 0.5),
      makeSine(n, sr, 1000, 0.8),
      makeSine(n, sr, 2000, 1.1),
    ];
    tr244.pressRecord();
    renderKernelOffline({ kernel: k244, totalSamples: n, blockSize: 256, inputs: inputs4 });
    const fourSnap = k244.getTelemetrySnapshot();
    expect(fourSnap.channelMeters[0].record.vu).toBeGreaterThan(0.15);
    expect(fourSnap.channelMeters[1].record.vu).toBeGreaterThan(fourSnap.channelMeters[0].record.vu);
    expect(fourSnap.channelMeters[2].record.vu).toBeGreaterThan(fourSnap.channelMeters[1].record.vu);
    expect(fourSnap.channelMeters[3].record.vu).toBeGreaterThan(fourSnap.channelMeters[2].record.vu);
  });

  it('6. Determinismo e inocuidad absoluta de medición sobre muestras grabadas y de salida', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
    const n = 8192;
    const in0 = makeSine(n, sr, 440, 0.7);
    const zero = new Float32Array(n);

    const runOnce = () => {
      const tape = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
      const k = new Tascam244DspKernel(sr, tape, tr, TASCAM_244_HARDWARE_CONFIG);
      k.setMasterFader(0.75, true);
      k.setPhonesLevel(0.8, true);
      k.setChannelState(0, makeChan(1, { inputSelect: 'mic-line', trimDb: 6, fader: 0.7, busLAssign: 1 }), true);
      tr.pressRecord();
      const rendered = renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 128, inputs: [in0, zero, zero, zero] });
      const snap = k.getTelemetrySnapshot();
      const recorded = new Float32Array(2048);
      tape.readBlock(0, 0, recorded, 2048);
      return { rendered, recorded, snap };
    };

    const a = runOnce();
    const b = runOnce();
    let maxOutDiff = 0;
    let maxTapeDiff = 0;
    for (let i = 0; i < a.rendered.left.length; i++) {
      maxOutDiff = Math.max(maxOutDiff, Math.abs(a.rendered.left[i] - b.rendered.left[i]));
    }
    for (let i = 0; i < a.recorded.length; i++) {
      maxTapeDiff = Math.max(maxTapeDiff, Math.abs(a.recorded[i] - b.recorded[i]));
    }
    expect(maxOutDiff).toBe(0);
    expect(maxTapeDiff).toBe(0);
  });

  it('7. Medidor RECORD refleja la cadena completa (PRE -> INSERT -> EQ -> FADER -> BUS/MASTER o DIRECT -> NR -> Cinta) en STOP/REC READY y al variar el fader hasta cero sin alterar cinta previa', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);

    for (const model of [TASCAM_244_HARDWARE_CONFIG, TEAC_144_HARDWARE_CONFIG]) {
      const is144 = model.identity.machineId === 'teac-144';
      const tape = new SparseTapeMedium(lenMeters, model.tapeSpeed.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(lenMeters, model.transport, model.cassette.defaultFormatSpec);
      const k = new Tascam244DspKernel(sr, tape, tr, model);

      k.setRecordingMode('sync');
      k.setMasterFader(0.75, true);
      k.setAvailablePhysicalInputs(2);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);

      const n = Math.round(sr * 0.35);
      const sig = makeSine(n, sr, 440, 0.5);
      const zero = new Float32Array(n);

      // 1) Sin armar grabación: INPUT activo pero RECORD debe permanecer en 0
      k.setChannelState(
        0,
        makeChan(1, { inputSelect: 'line', fader: 0.75, pan: -1, busLAssign: 'off', recArmed: false }),
        true
      );
      renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [sig, zero, zero, zero] });
      expect(k.getTelemetrySnapshot().channelMeters[0].input.vu).toBeCloseTo(0.5, 1);
      expect(k.getTelemetrySnapshot().channelMeters[0].record.vu).toBe(0);

      // 2) CH 1 armado (BUS L -> P1) en STOP con Fader=0.8: RECORD responde proporcionalmente sin escribir cinta todavía
      k.setChannelState(
        0,
        makeChan(1, {
          inputSelect: 'line',
          fader: 0.8,
          pan: -1,
          busLAssign: 1,
          recArmed: true,
          eqLowMidFreqHz: is144 ? 100 : 250,
          eqMidHighFreqHz: is144 ? 10000 : 3000,
        }),
        true
      );
      renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [sig, zero, zero, zero] });
      const armedStopHigh = k.getTelemetrySnapshot();
      const armedStopHighInputVu = armedStopHigh.channelMeters[0].input.vu;
      const armedStopHighRecordVu = armedStopHigh.channelMeters[0].record.vu;
      expect(armedStopHighInputVu).toBeCloseTo(0.5, 1);
      expect(armedStopHighRecordVu).toBeGreaterThan(0.3);
      // Cinta sigue intacta (no escribe en STOP)
      expect(Math.abs(tape.readSample(0, 1000))).toBe(0);

      // 3) En REC READY: subir/bajar Fader cambia RECORD proporcionalmente mientras INPUT no cambia
      tr.pressRecordReady();
      k.setChannelState(
        0,
        makeChan(1, {
          inputSelect: 'line',
          fader: 0.35,
          pan: -1,
          busLAssign: 1,
          recArmed: true,
          eqLowMidFreqHz: is144 ? 100 : 250,
          eqMidHighFreqHz: is144 ? 10000 : 3000,
        }),
        true
      );
      renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [sig, zero, zero, zero] });
      const readyMid = k.getTelemetrySnapshot();
      const readyMidInputVu = readyMid.channelMeters[0].input.vu;
      const readyMidRecordVu = readyMid.channelMeters[0].record.vu;
      const readyMidRecordPeak = readyMid.channelMeters[0].record.peak;
      expect(readyMidInputVu).toBeCloseTo(armedStopHighInputVu, 2);
      expect(readyMidRecordVu).toBeGreaterThan(0.05);
      expect(readyMidRecordVu).toBeLessThan(armedStopHighRecordVu * 0.65);
      expect(readyMid.trackLevels[0]).toBeCloseTo(readyMidRecordVu, 4);

      // 4) Bajar Fader completamente a 0 -> RECORD cae a 0 (INPUT intacto)
      k.setChannelState(
        0,
        makeChan(1, {
          inputSelect: 'line',
          fader: 0,
          pan: -1,
          busLAssign: 1,
          recArmed: true,
          eqLowMidFreqHz: is144 ? 100 : 250,
          eqMidHighFreqHz: is144 ? 10000 : 3000,
        }),
        true
      );
      renderKernelOffline({ kernel: k, totalSamples: n, blockSize: 256, inputs: [sig, zero, zero, zero] });
      const readyZeroImmediate = k.getTelemetrySnapshot();
      expect(readyZeroImmediate.channelMeters[0].input.vu).toBeCloseTo(armedStopHighInputVu, 2);
      expect(readyZeroImmediate.channelMeters[0].record.instant).toBeLessThan(0.01);
      expect(Math.abs(tape.readSample(0, 1000))).toBe(0);

      // Tras ~2s de decaimiento balístico del medidor VU/Peak, VU cae completamente a 0
      const settleN = Math.round(sr * 2.0);
      const sigSettle = makeSine(settleN, sr, 440, 0.5);
      const zeroSettle = new Float32Array(settleN);
      renderKernelOffline({ kernel: k, totalSamples: settleN, blockSize: 256, inputs: [sigSettle, zeroSettle, zeroSettle, zeroSettle] });
      const readyZeroSettled = k.getTelemetrySnapshot();
      expect(readyZeroSettled.channelMeters[0].record.instant).toBe(0);
      expect(readyZeroSettled.channelMeters[0].record.vu).toBe(0);
      expect(readyZeroSettled.channelMeters[0].record.peak).toBeLessThan(readyMidRecordPeak * 0.05);
    }

    // 5) Inocuidad absoluta del preview en STOP/REC READY sobre la escritura real cuando arranca RECORD
    const runRecordDirect = (withPreviewFirst: boolean) => {
      const tape = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
      const tr = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
      const k = new Tascam244DspKernel(sr, tape, tr, TASCAM_244_HARDWARE_CONFIG);
      k.setMasterFader(0.75, true);
      k.setChannelState(0, makeChan(1, { inputSelect: 'line', fader: 0.75, pan: -1, busLAssign: 1, recArmed: true }), true);
      const nBlock = 4096;
      const tone = makeSine(nBlock, sr, 440, 0.6);
      const zero = new Float32Array(nBlock);
      if (withPreviewFirst) {
        tr.pressRecordReady();
        renderKernelOffline({ kernel: k, totalSamples: nBlock, blockSize: 256, inputs: [tone, zero, zero, zero] });
      }
      tr.pressRecord();
      renderKernelOffline({ kernel: k, totalSamples: 8192, blockSize: 256, inputs: [tone, zero, zero, zero] });
      const out = new Float32Array(2048);
      tape.readBlock(0, 1024, out, 2048);
      return out;
    };
    const withoutPreview = runRecordDirect(false);
    const afterPreview = runRecordDirect(true);
    let maxDiff = 0;
    for (let i = 0; i < withoutPreview.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(withoutPreview[i] - afterPreview[i]));
    }
    expect(maxDiff).toBe(0);
  });

  it('8. Recuperación limpia tras sobrecarga extrema (sin aguja pegada), monotonicidad de ángulo y medición Master L/R independiente', () => {
    const sr = PROJECT_SAMPLE_RATE;

    // Monotonicidad angular estricta desde silencio hasta +6 VU
    const probeLevels = [0, 0.005, 0.02, 0.1, 0.3162, 0.5623, 0.7079, 1.0, 1.4125, 1.9953];
    for (let i = 1; i < probeLevels.length; i++) {
      expect(vuLinearToNeedleAngle(probeLevels[i])).toBeGreaterThan(
        vuLinearToNeedleAngle(probeLevels[i - 1])
      );
    }
    // Saturación mecánica acotada a +44°
    expect(vuLinearToNeedleAngle(20)).toBe(44);

    // Sobrecarga fuerte (+24 dB Trim) seguida de silencio completo -> aguja, peak y clip deben recuperarse sin quedar congelados
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);
    const tape = new SparseTapeMedium(lenMeters, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, sr);
    const tr = new TransportEngine(lenMeters, TASCAM_244_HARDWARE_CONFIG.transport);
    const k = new Tascam244DspKernel(sr, tape, tr, TASCAM_244_HARDWARE_CONFIG);

    k.setMasterFader(0.85, true);
    k.setChannelState(
      0,
      makeChan(1, { inputSelect: 'mic-line', trimDb: 24, fader: 0.85, pan: -1 }),
      true
    );
    k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
    k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);

    const nHot = Math.round(sr * 0.3);
    const nSil = Math.round(sr * 2.2);
    const hot = makeSine(nHot, sr, 440, 0.9);
    const zeroHot = new Float32Array(nHot);
    const zeroSil = new Float32Array(nSil);

    renderKernelOffline({ kernel: k, totalSamples: nHot, blockSize: 256, inputs: [hot, zeroHot, zeroHot, zeroHot] });
    const hotSnap = k.getTelemetrySnapshot();
    expect(hotSnap.channelMeters[0].input.clip).toBe(true);
    expect(vuLinearToNeedleAngle(hotSnap.channelMeters[0].input.vu)).toBeGreaterThan(36);
    expect(hotSnap.masterMeters[0].vu).toBeGreaterThan(1.0);
    expect(hotSnap.masterMeters[1].vu).toBeLessThan(0.05); // Pan = -1 -> L domina sobre R

    renderKernelOffline({ kernel: k, totalSamples: nSil, blockSize: 256, inputs: [zeroSil, zeroSil, zeroSil, zeroSil] });
    const coolSnap = k.getTelemetrySnapshot();
    expect(coolSnap.channelMeters[0].input.clip).toBe(false);
    expect(coolSnap.channelMeters[0].input.vu).toBeLessThan(0.001);
    expect(vuLinearToNeedleAngle(coolSnap.channelMeters[0].input.vu)).toBeLessThan(-44.5);
    expect(coolSnap.masterMeters[0].vu).toBeLessThan(0.005);
    expect(coolSnap.masterMeters[0].clip).toBe(false);
  });
});

