import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/ChannelPreamp';
import { Pb44PatchbayUnit } from '../../machines/yamahaMt44/Pb44PatchbayUnit';
import { YamahaMt44System } from '../../machines/yamahaMt44/YamahaMt44System';

function makeSine(length: number, freqHz: number, amp: number): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / PROJECT_SAMPLE_RATE);
  }
  return out;
}

function measureToneRms(buf: Float32Array, freqHz: number): number {
  const start = Math.floor(buf.length * 0.25);
  const end = Math.floor(buf.length * 0.85);
  const len = end - start;
  let re = 0;
  let im = 0;
  let winSum = 0;
  const w = (2 * Math.PI * freqHz) / PROJECT_SAMPLE_RATE;
  for (let i = 0; i < len; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (len - 1)));
    const x = buf[start + i] * hann;
    re += x * Math.cos(w * i);
    im -= x * Math.sin(w * i);
    winSum += hann;
  }
  return (Math.sqrt(re * re + im * im) / Math.max(1e-9, winSum)) * Math.SQRT2;
}

describe('Yamaha PB44 Passive Patchbay (Etapa 5) & Integración Física MM30 <-> PB44 <-> MT44', () => {
  it('1. Conexiones normalizadas pasivas (ganancia unitaria exacta) y selectores MIXER OUT (TAPE OUT / L / R)', () => {
    const pb44 = new Pb44PatchbayUnit();
    const frame = {
      mm30TapeOut: [0.1, 0.2, 0.3, 0.4] as const,
      mm30LineOutL: -0.5,
      mm30LineOutR: 0.75,
      mt44LineOut: [0.11, 0.22, 0.33, 0.44] as const,
    };

    // Normalizado por defecto: TAPE OUT 1..4 -> MT44 LINE IN 1..4 y MT44 LINE OUT 1..4 -> MM30 TAPE IN 1..4
    const norm = pb44.routeSample(frame);
    expect(norm.mt44LineIn).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(norm.mm30TapeIn).toEqual([0.11, 0.22, 0.33, 0.44]);

    // Selectores MIXER OUT en pista 3 = bus-l y pista 4 = bus-r
    pb44.setMixerOutSelector(3, 'bus-l');
    pb44.setMixerOutSelector(4, 'bus-r');
    const routed = pb44.routeSample(frame);
    expect(routed.mt44LineIn).toEqual([0.1, 0.2, -0.5, 0.75]);
  });

  it('2. Terminales Recording & Replay System Accessory (normalizados vs parcheados) y cables manuales', () => {
    const pb44 = new Pb44PatchbayUnit();
    const frame = {
      mm30TapeOut: [0.4, 0.2, 0.1, 0.05] as const,
      mm30LineOutL: 0.6,
      mm30LineOutR: -0.6,
      mt44LineOut: [0.5, 0.25, 0.125, 0.0625] as const,
    };

    const accessory = {
      processRecordingAccessory: (t: number, s: number) => (t === 0 ? s * 0.5 : s),
      processReplayAccessory: (t: number, s: number) => (t === 1 ? -s : s),
    };

    // Sin parchear -> normalizados (el procesador externo NO interviene)
    const unpatched = pb44.routeSample(frame, accessory);
    expect(unpatched.mt44LineIn[0]).toBeCloseTo(0.4, 6);
    expect(unpatched.mm30TapeIn[1]).toBeCloseTo(0.25, 6);

    // Parcheando Recording Accessory Ch 1 y Replay Accessory Ch 2 -> rompe normalización e inserta FX
    pb44.setRecordingAccessoryPatched(1, true);
    pb44.setReplayAccessoryPatched(2, true);
    const patched = pb44.routeSample(frame, accessory);
    expect(patched.mt44LineIn[0]).toBeCloseTo(0.2, 6);
    expect(patched.mm30TapeIn[1]).toBeCloseTo(-0.25, 6);

    // Cable manual: parchear MM30 TAPE OUT 1 -> MT44 LINE IN 4 rompe el selector de pista 4
    pb44.connectPatchCord('mm30-tape-out-1', 'mt44-line-in-4');
    const corded = pb44.routeSample(frame, accessory);
    expect(corded.mt44LineIn[3]).toBeCloseTo(0.4, 6);
  });

  it('3. Flujo real completo de bounce: pistas 1 y 2 del MT44 -> PB44 Replay -> MM30 -> LINE OUT L -> PB44 -> pista 4 del MT44', () => {
    const sys = new YamahaMt44System({ sampleRate: PROJECT_SAMPLE_RATE });
    const frames = Math.floor(PROJECT_SAMPLE_RATE * 0.3);

    // Paso 1: grabar 400 Hz en pista 1 y 950 Hz en pista 2 vía MM30 TAPE OUT -> PB44 -> MT44
    sys.mm30.setChannelState(1, { inputSource: 'mic-line', trimDb: 0, fader: 0.75, pan: 0 }, true);
    sys.mm30.setChannelState(2, { inputSource: 'mic-line', trimDb: 0, fader: 0.75, pan: 0 }, true);
    sys.pb44.setMixerOutSelector(1, 'tape-out');
    sys.pb44.setMixerOutSelector(2, 'tape-out');
    sys.mt44.setTrackMode(1, 'rec');
    sys.mt44.setTrackMode(2, 'rec');
    sys.mt44.pressRecord();
    sys.processBlock(
      {
        micLineIn: [
          makeSine(frames, 400, NOMINAL_0VU_INTERNAL),
          makeSine(frames, 950, NOMINAL_0VU_INTERNAL),
          null,
          null,
        ],
      },
      frames
    );
    sys.mt44.pressStop();

    // Paso 2: bounce real de pistas 1 y 2 hacia pista 4 usando MM30 LINE OUT L -> PB44 ('bus-l') -> MT44 Pista 4
    sys.mt44.seekToMeters(0);
    sys.mt44.setTrackMode(1, 'play');
    sys.mt44.setTrackMode(2, 'play');
    sys.mt44.setTrackMode(4, 'rec');
    sys.mm30.setChannelState(1, { inputSource: 'tape', fader: 0.75, pan: -1 }, true);
    sys.mm30.setChannelState(2, { inputSource: 'tape', fader: 0.75, pan: -1 }, true);
    sys.mm30.setChannelState(3, { inputSource: 'off' }, true);
    sys.mm30.setChannelState(4, { inputSource: 'off' }, true);
    sys.pb44.setMixerOutSelector(4, 'bus-l');

    sys.mt44.pressRecord();
    sys.processBlock({ micLineIn: [null, null, null, null] }, frames);
    sys.mt44.pressStop();

    // Paso 3: reproducir SOLO la pista 4 y verificar que contiene ambos tonos (400 Hz y 950 Hz)
    sys.mt44.seekToMeters(0);
    sys.mt44.setTrackMode(4, 'play');
    sys.mt44.pressPlay();
    const pb = sys.processBlock({ micLineIn: [null, null, null, null] }, frames);
    sys.mt44.pressStop();

    const bounced400 = measureToneRms(pb.mt44LineOut[3], 400);
    const bounced950 = measureToneRms(pb.mt44LineOut[3], 950);
    expect(bounced400).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.35);
    expect(bounced950).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.35);
  });
});
