/**
 * Deterministically synthesizes an original 4-track musical demo session inside C.A.S.E.
 * at the given sampleRate so the CATSAM 246 permanent reference cassette plays
 * balanced, clip-free 4-track music immediately.
 * Origin: newly synthesized in C.A.S.E. (not recovered from an external tape).
 * Progression: Am7 -> D9 -> Fmaj7 -> E7 (8 bars @ 114 BPM ≈ 16.84 seconds).
 */
const DEMO_BPM = 114;
const DEMO_BEATS_PER_BAR = 4;
const DEMO_NUM_BARS = 8;
const MAX_DEMO_STEMS_CACHE_ENTRIES = 1;

const DEMO_STEMS_CACHE = new Map<
  number,
  [Float32Array, Float32Array, Float32Array, Float32Array]
>();

export function getDemoFourTrackDurationSeconds(sampleRate: number): number {
  const duration = (60 / DEMO_BPM) * DEMO_BEATS_PER_BAR * DEMO_NUM_BARS;
  return Math.floor(duration * sampleRate) / sampleRate;
}

export function clearDemoStemsCache(): void {
  DEMO_STEMS_CACHE.clear();
}

export function getDemoStemsCacheSize(): number {
  return DEMO_STEMS_CACHE.size;
}

export function generateDemoFourTrackSession(sampleRate: number): [Float32Array, Float32Array, Float32Array, Float32Array] {
  const cached = DEMO_STEMS_CACHE.get(sampleRate);
  if (cached) {
    DEMO_STEMS_CACHE.delete(sampleRate);
    DEMO_STEMS_CACHE.set(sampleRate, cached);
    return cached;
  }

  const bpm = DEMO_BPM;
  const beatSec = 60 / bpm;
  const barSec = beatSec * DEMO_BEATS_PER_BAR;
  const numBars = DEMO_NUM_BARS;
  const duration = barSec * numBars;
  const totalSamples = Math.floor(duration * sampleRate);

  const track1 = new Float32Array(totalSamples); // Analog Drum Machine
  const track2 = new Float32Array(totalSamples); // Electric / Analog Bass
  const track3 = new Float32Array(totalSamples); // Warm Vintage Rhodes Chords
  const track4 = new Float32Array(totalSamples); // Analog Mono Synth / Guitar Lead

  // Deterministic pseudo-random for crisp hi-hat / snare noise
  let seed = 19820424;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  const expStep = (rate: number) => Math.exp(-rate / sampleRate);
  const invSampleRate = 1 / sampleRate;
  const twoPi = 2 * Math.PI;

  // Helper to add a grain/hit at a time offset
  const addDrumKick = (timeSec: number, amp: number) => {
    const start = Math.floor(timeSec * sampleRate);
    const len = Math.min(Math.floor(0.26 * sampleRate), totalSamples - start);
    let pitchDecay = 1;
    let env = amp;
    let click = 0.35;
    const pitchStep = expStep(26);
    const envStep = expStep(14);
    const clickStep = expStep(140);
    for (let i = 0; i < len; i++) {
      const t = i * invSampleRate;
      const freq = 135 * pitchDecay + 46;
      const sample = (Math.sin(twoPi * freq * t) + click) * env;
      track1[start + i] += Math.tanh(sample * 1.15);
      pitchDecay *= pitchStep;
      env *= envStep;
      click *= clickStep;
    }
  };

  const addDrumSnare = (timeSec: number, amp: number) => {
    const start = Math.floor(timeSec * sampleRate);
    const len = Math.min(Math.floor(0.22 * sampleRate), totalSamples - start);
    let lp = 0;
    let pitchDecay = 1;
    let bodyEnv = 0.55 * amp;
    let wireEnv = 0.7 * amp;
    const pitchStep = expStep(12);
    const bodyStep = expStep(20);
    const wireStep = expStep(16);
    for (let i = 0; i < len; i++) {
      const t = i * invSampleRate;
      const body = Math.sin(twoPi * (185 * pitchDecay + 120) * t) * bodyEnv;
      const rawNoise = rand();
      lp = lp * 0.45 + rawNoise * 0.55;
      const wires = (rawNoise - lp * 0.5) * wireEnv;
      track1[start + i] += body + wires;
      pitchDecay *= pitchStep;
      bodyEnv *= bodyStep;
      wireEnv *= wireStep;
    }
  };

  const addHiHat = (timeSec: number, open: boolean, amp: number) => {
    const start = Math.floor(timeSec * sampleRate);
    const len = Math.min(Math.floor((open ? 0.24 : 0.065) * sampleRate), totalSamples - start);
    let prev = 0;
    let env = amp;
    const envStep = expStep(open ? 11 : 48);
    // Oscillator recurrences for 3420 Hz & 5180 Hz
    const wA = twoPi * 3420 * invSampleRate;
    const cosA = Math.cos(wA);
    const sinA = Math.sin(wA);
    let sA = 0;
    let cA = 1;
    const wB = twoPi * 5180 * invSampleRate;
    const cosB = Math.cos(wB);
    const sinB = Math.sin(wB);
    let sB = 0;
    let cB = 1;
    for (let i = 0; i < len; i++) {
      const n = rand();
      const hp = n - prev * 0.92;
      prev = n;
      const metallic = (sA + sB) * 0.2;
      track1[start + i] += (hp * 0.8 + metallic) * env;
      env *= envStep;
      const nsA = sA * cosA + cA * sinA;
      cA = cA * cosA - sA * sinA;
      sA = nsA;
      const nsB = sB * cosB + cB * sinB;
      cB = cB * cosB - sB * sinB;
      sB = nsB;
    }
  };

  // Track 1: 8 bars of crisp 1982 analog drum pattern
  const sixteenth = beatSec / 4;
  const totalSixteenths = numBars * 16;
  for (let s = 0; s < totalSixteenths; s++) {
    const t = s * sixteenth;
    const step = s % 16;
    const bar = Math.floor(s / 16);

    // Kick
    if (step === 0 || step === 7 || step === 10 || (bar % 2 === 1 && step === 14)) {
      addDrumKick(t, step === 0 ? 0.82 : 0.68);
    }
    // Snare
    if (step === 4 || step === 12 || (bar === 7 && (step === 14 || step === 15))) {
      addDrumSnare(t, step === 4 || step === 12 ? 0.65 : 0.42);
    }
    // Hi-hats
    if (step % 2 === 0) {
      const isOpen = step === 14 && bar % 2 === 0;
      addHiHat(t, isOpen, step % 4 === 0 ? 0.34 : 0.2);
    } else if (step === 11 || step === 15) {
      addHiHat(t, false, 0.14);
    }
  }

  // Chord progression: Am7 | D9 | Fmaj7 | E7 (repeats twice for 8 bars)
  const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

  // Track 2: Warm electric bass notes
  const bassPattern: Array<{ step: number; midi: number; durSteps: number; vel: number }> = [
    // Bar 0 (Am)
    { step: 0, midi: 45, durSteps: 3, vel: 0.75 },
    { step: 6, midi: 45, durSteps: 1.5, vel: 0.58 },
    { step: 8, midi: 48, durSteps: 2, vel: 0.65 },
    { step: 10, midi: 52, durSteps: 3, vel: 0.7 },
    { step: 14, midi: 50, durSteps: 1.5, vel: 0.55 },
    // Bar 1 (D)
    { step: 16, midi: 38, durSteps: 3, vel: 0.78 },
    { step: 22, midi: 45, durSteps: 1.5, vel: 0.6 },
    { step: 24, midi: 48, durSteps: 2, vel: 0.66 },
    { step: 26, midi: 50, durSteps: 3, vel: 0.72 },
    { step: 30, midi: 45, durSteps: 1.5, vel: 0.58 },
    // Bar 2 (Fmaj7)
    { step: 32, midi: 41, durSteps: 3, vel: 0.75 },
    { step: 38, midi: 41, durSteps: 1.5, vel: 0.58 },
    { step: 40, midi: 45, durSteps: 2, vel: 0.65 },
    { step: 42, midi: 48, durSteps: 3, vel: 0.7 },
    { step: 46, midi: 45, durSteps: 1.5, vel: 0.55 },
    // Bar 3 (E7)
    { step: 48, midi: 40, durSteps: 3, vel: 0.78 },
    { step: 54, midi: 40, durSteps: 1.5, vel: 0.6 },
    { step: 56, midi: 44, durSteps: 2, vel: 0.66 },
    { step: 58, midi: 47, durSteps: 3, vel: 0.72 },
    { step: 62, midi: 43, durSteps: 1.5, vel: 0.62 },
  ];

  const decay22Step = expStep(2.2);
  const decay8Step = expStep(8);
  const attackLenBass = 0.008 * sampleRate;
  const releaseLenBass = 0.03 * sampleRate;
  for (let rep = 0; rep < 2; rep++) {
    const stepOffset = rep * 64;
    for (const note of bassPattern) {
      const start = Math.floor((note.step + stepOffset) * sixteenth * sampleRate);
      const len = Math.min(Math.floor(note.durSteps * sixteenth * sampleRate), totalSamples - start);
      const w = twoPi * midiToFreq(note.midi) * invSampleRate;
      const cosW = Math.cos(w);
      const sinW = Math.sin(w);
      let s1 = 0;
      let c1 = 1;
      let decay = 1;
      let harmEnv = 1;
      for (let i = 0; i < len; i++) {
        const attack = i < attackLenBass ? i / attackLenBass : 1;
        const release = i > len - releaseLenBass ? Math.max(0, (len - i) / releaseLenBass) : 1;
        const env = attack * release * decay;
        const s2 = 2 * s1 * c1;
        const c2 = c1 * c1 - s1 * s1;
        const s3 = s2 * c1 + c2 * s1;
        const tone = s1 * 0.75 + s2 * (0.3 + 0.25 * harmEnv) + s3 * 0.14 * harmEnv;
        track2[start + i] += Math.tanh(tone * 1.1) * env * note.vel;
        decay *= decay22Step;
        harmEnv *= decay8Step;
        const ns1 = s1 * cosW + c1 * sinW;
        c1 = c1 * cosW - s1 * sinW;
        s1 = ns1;
      }
    }
  }

  // Track 3: Warm Vintage Electric Piano (Rhodes-like additive tines + tremolo)
  const chords: Array<{ step: number; notes: number[]; durSteps: number; vel: number }> = [
    { step: 0, notes: [57, 60, 64, 67], durSteps: 10, vel: 0.34 }, // Am7
    { step: 11, notes: [57, 60, 64, 67], durSteps: 4.5, vel: 0.24 },
    { step: 16, notes: [54, 60, 64, 69], durSteps: 10, vel: 0.34 }, // D9
    { step: 27, notes: [54, 60, 64, 69], durSteps: 4.5, vel: 0.24 },
    { step: 32, notes: [53, 57, 60, 64], durSteps: 10, vel: 0.34 }, // Fmaj7
    { step: 43, notes: [53, 57, 60, 64], durSteps: 4.5, vel: 0.24 },
    { step: 48, notes: [52, 56, 59, 62], durSteps: 10, vel: 0.34 }, // E7
    { step: 59, notes: [52, 56, 59, 62], durSteps: 4.5, vel: 0.24 },
  ];

  const decay135Step = expStep(1.35);
  const decay28Step = expStep(28);
  const wTrem = twoPi * 3.8 * invSampleRate;
  const cosTrem = Math.cos(wTrem);
  const sinTrem = Math.sin(wTrem);
  const attackLenRhodes = 0.012 * sampleRate;
  const releaseLenRhodes = 0.06 * sampleRate;

  for (let rep = 0; rep < 2; rep++) {
    const stepOffset = rep * 64;
    for (const chord of chords) {
      const start = Math.floor((chord.step + stepOffset) * sixteenth * sampleRate);
      const len = Math.min(Math.floor(chord.durSteps * sixteenth * sampleRate), totalSamples - start);
      const nNotes = chord.notes.length;
      const cosW = new Float64Array(nNotes);
      const sinW = new Float64Array(nNotes);
      const s1 = new Float64Array(nNotes);
      const c1 = new Float64Array(nNotes);
      const cosW7 = new Float64Array(nNotes);
      const sinW7 = new Float64Array(nNotes);
      const s7 = new Float64Array(nNotes);
      const c7 = new Float64Array(nNotes);
      for (let k = 0; k < nNotes; k++) {
        const w = twoPi * midiToFreq(chord.notes[k]) * invSampleRate;
        cosW[k] = Math.cos(w);
        sinW[k] = Math.sin(w);
        c1[k] = 1;
        cosW7[k] = Math.cos(7 * w);
        sinW7[k] = Math.sin(7 * w);
        c7[k] = 1;
      }

      let decay = 1;
      let tineEnv = 0.14;
      let sTr = 0;
      let cTr = 1;
      for (let i = 0; i < len; i++) {
        const attack = i < attackLenRhodes ? i / attackLenRhodes : 1;
        const release = i > len - releaseLenRhodes ? Math.max(0, (len - i) / releaseLenRhodes) : 1;
        const envScale = attack * release * decay * (0.86 + 0.14 * sTr) * chord.vel;
        let chordSum = 0;
        for (let k = 0; k < nNotes; k++) {
          const sk = s1[k];
          const ck = c1[k];
          const s2k = 2 * sk * ck;
          const body = sk * 0.8 + s2k * 0.18;
          const tine = s7[k] * tineEnv;
          chordSum += body + tine;

          const cwk = cosW[k];
          const swk = sinW[k];
          s1[k] = sk * cwk + ck * swk;
          c1[k] = ck * cwk - sk * swk;

          const s7k = s7[k];
          const c7k = c7[k];
          const cw7 = cosW7[k];
          const sw7 = sinW7[k];
          s7[k] = s7k * cw7 + c7k * sw7;
          c7[k] = c7k * cw7 - s7k * sw7;
        }
        track3[start + i] += chordSum * envScale;
        decay *= decay135Step;
        tineEnv *= decay28Step;
        const nsTr = sTr * cosTrem + cTr * sinTrem;
        cTr = cTr * cosTrem - sTr * sinTrem;
        sTr = nsTr;
      }
    }
  }

  // Track 4: Analog Mono Synth / Chorus Lead Melody
  const leadNotes: Array<{ step: number; midi: number; durSteps: number; vel: number }> = [
    { step: 2, midi: 72, durSteps: 3, vel: 0.42 },
    { step: 6, midi: 74, durSteps: 2, vel: 0.38 },
    { step: 8, midi: 76, durSteps: 4, vel: 0.46 },
    { step: 14, midi: 74, durSteps: 2, vel: 0.36 },

    { step: 18, midi: 72, durSteps: 3, vel: 0.42 },
    { step: 22, midi: 69, durSteps: 4, vel: 0.44 },
    { step: 28, midi: 72, durSteps: 3, vel: 0.38 },

    { step: 34, midi: 76, durSteps: 3, vel: 0.45 },
    { step: 38, midi: 79, durSteps: 3, vel: 0.48 },
    { step: 42, midi: 76, durSteps: 4, vel: 0.42 },

    { step: 50, midi: 74, durSteps: 3, vel: 0.44 },
    { step: 54, midi: 72, durSteps: 2, vel: 0.38 },
    { step: 56, midi: 71, durSteps: 5, vel: 0.46 },
    { step: 62, midi: 69, durSteps: 2, vel: 0.34 },
  ];

  const cutoffStep = expStep(3.5);
  const wVib = twoPi * 5.2 * invSampleRate;
  const cosVib = Math.cos(wVib);
  const sinVib = Math.sin(wVib);
  const attackLenLead = 0.025 * sampleRate;
  const releaseLenLead = 0.05 * sampleRate;
  const vibRampLen = 0.15 * sampleRate;
  for (let rep = 0; rep < 2; rep++) {
    const stepOffset = rep * 64;
    for (const note of leadNotes) {
      const start = Math.floor((note.step + stepOffset) * sixteenth * sampleRate);
      const len = Math.min(Math.floor(note.durSteps * sixteenth * sampleRate), totalSamples - start);
      // Slight octave lift on second repeat
      const f = midiToFreq(note.midi + (rep === 1 && note.step >= 32 ? 12 : 0));
      let lp = 0;
      let cutEnv = 0.18;
      let sV = 0;
      let cV = 1;
      for (let i = 0; i < len; i++) {
        const t = i * invSampleRate;
        const attack = i < attackLenLead ? i / attackLenLead : 1;
        const release = i > len - releaseLenLead ? Math.max(0, (len - i) / releaseLenLead) : 1;
        const vibRamp = i < vibRampLen ? i / vibRampLen : 1;
        const vib = 1 + 0.004 * sV * vibRamp;
        const phase = (f * vib * t) % 1;
        // Soft analog saw/pulse blend
        const saw = 2 * phase - 1;
        const pulse = phase < 0.35 ? 0.8 : -0.8;
        const raw = saw * 0.55 + pulse * 0.45;
        const cutoff = 0.08 + cutEnv;
        lp = lp + cutoff * (raw - lp);
        track4[start + i] += lp * attack * release * note.vel;
        cutEnv *= cutoffStep;
        const nsV = sV * cosVib + cV * sinVib;
        cV = cV * cosVib - sV * sinVib;
        sV = nsV;
      }
    }
  }

  // Balance track levels for clean headroom (< 0.85 peak per track, zero digital clipping)
  // and equal musical presence across drums, bass, Rhodes, and mono synth lead.
  const trackGains = [0.58, 0.85, 0.72, 1.75] as const;
  const tracks: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    track1,
    track2,
    track3,
    track4,
  ];
  const fadeInSamples = Math.min(totalSamples, Math.max(1, Math.floor(0.002 * sampleRate)));
  const fadeOutSamples = Math.min(totalSamples, Math.max(1, Math.floor(0.08 * sampleRate)));

  for (let ch = 0; ch < 4; ch++) {
    const arr = tracks[ch];
    const g = trackGains[ch];
    for (let i = 0; i < totalSamples; i++) {
      arr[i] *= g;
    }
    for (let i = 0; i < fadeInSamples; i++) {
      const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInSamples));
      arr[i] *= w;
    }
    const fadeOutStart = totalSamples - fadeOutSamples;
    for (let i = 0; i < fadeOutSamples; i++) {
      const remaining = fadeOutSamples - 1 - i;
      const w = 0.5 * (1 - Math.cos((Math.PI * remaining) / Math.max(1, fadeOutSamples - 1)));
      arr[fadeOutStart + i] *= w;
    }
  }

  const result: [Float32Array, Float32Array, Float32Array, Float32Array] = tracks;
  if (DEMO_STEMS_CACHE.has(sampleRate)) {
    DEMO_STEMS_CACHE.delete(sampleRate);
  }
  while (DEMO_STEMS_CACHE.size >= MAX_DEMO_STEMS_CACHE_ENTRIES) {
    const oldestKey = DEMO_STEMS_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    DEMO_STEMS_CACHE.delete(oldestKey);
  }
  DEMO_STEMS_CACHE.set(sampleRate, result);
  return result;
}
