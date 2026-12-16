import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { decodeAudioFileBuffer, parseWavPcmBuffer } from '../../audio/AudioFileDecoder';
import { PROJECT_PCM_BIT_DEPTH, PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { encodePcmWav } from '../../audio/wavEncoder';
import { AudioEngine } from '../../engine/AudioEngine';
import { AudioImportAssignmentDialog } from '../../ui/dialogs/AudioImportAssignmentDialog';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';

function createPolyCrc8(data: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function createPolyCrc16(data: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/**
 * Generates a valid, spec-compliant lossless FLAC binary file using VERBATIM subframes
 * so @wasm-audio-decoders/flac decodes real independent L/R audio samples without AudioContext.
 */
function buildVerbatimFlacBuffer(channels: Float32Array[], sampleRate = 44100): ArrayBuffer {
  const numChannels = channels.length;
  const blockSize = channels[0].length;
  const bitsPerSample = 16;

  // STREAMINFO (34 bytes)
  const streamInfo = new Uint8Array(34);
  const siDv = new DataView(streamInfo.buffer);
  siDv.setUint16(0, blockSize, false);
  siDv.setUint16(2, blockSize, false);
  // minFrameSize (3B) = 0, maxFrameSize (3B) = 0 -> already 0
  // 20-bit sampleRate, 3-bit (channels - 1), 5-bit (bps - 1), 36-bit totalSamples
  const srHigh = (sampleRate >> 12) & 0xff;
  const srMid = (sampleRate >> 4) & 0xff;
  const srLowAndChBps =
    ((sampleRate & 0x0f) << 4) | (((numChannels - 1) & 0x07) << 1) | (((bitsPerSample - 1) >> 4) & 0x01);
  const bpsLowAndTotalHigh = (((bitsPerSample - 1) & 0x0f) << 4) | 0; // totalSamples < 2^32
  streamInfo[10] = srHigh;
  streamInfo[11] = srMid;
  streamInfo[12] = srLowAndChBps;
  streamInfo[13] = bpsLowAndTotalHigh;
  siDv.setUint32(14, blockSize, false);

  // Frame Header:
  // Sync code (14 bits) + reserved(1=0) + blocking strategy (1=0 fixed): 0xFF 0xF8
  // Block size bits = 1010 (fixed 1024 samples), sampleRate bits = 1001 (44.1 kHz) -> 0xA9
  // Channel assignment: 0000 (mono) or 0001 (2ch independent L/R); sampleSize = 100 (16-bit); reserved=0 -> ((chAssign << 4) | 0x08)
  const chAssign = numChannels === 1 ? 0 : 1;
  const headerPrefix = new Uint8Array([
    0xff,
    0xf8,
    0xa9,
    (chAssign << 4) | 0x08,
    0x00, // UTF-8 frame number = 0
  ]);
  const headerCrc8 = createPolyCrc8(headerPrefix);

  // Subframes (verbatim: 1 byte 0x02 followed by blockSize * int16 BE)
  const subframeByteLen = 1 + blockSize * 2;
  const frameLen = headerPrefix.length + 1 + numChannels * subframeByteLen + 2;
  const totalBytes = 4 + 4 + streamInfo.length + frameLen;
  const out = new Uint8Array(totalBytes);
  let pos = 0;

  // 'fLaC'
  out[pos++] = 0x66;
  out[pos++] = 0x4c;
  out[pos++] = 0x61;
  out[pos++] = 0x43;

  // Metadata block header: last=1, type=0, length=34
  out[pos++] = 0x80;
  out[pos++] = 0x00;
  out[pos++] = 0x00;
  out[pos++] = 34;
  out.set(streamInfo, pos);
  pos += 34;

  const frameStart = pos;
  out.set(headerPrefix, pos);
  pos += headerPrefix.length;
  out[pos++] = headerCrc8;

  const outDv = new DataView(out.buffer);
  for (let c = 0; c < numChannels; c++) {
    out[pos++] = 0x02; // zero wasted bit (0), VERBATIM type (000001), padding (0)
    const chData = channels[c];
    for (let s = 0; s < blockSize; s++) {
      const clamped = Math.max(-1, Math.min(1, chData[s]));
      const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      outDv.setInt16(pos, int16, false);
      pos += 2;
    }
  }

  const crc16 = createPolyCrc16(out.subarray(frameStart, pos));
  outDv.setUint16(pos, crc16, false);
  return out.buffer;
}

/**
 * Generates minimal valid MPEG-1 Layer III (MP3) frames (44.1 kHz, 128 kbps, stereo or mono)
 * so mpg123-decoder decodes real MP3 bitstreams in tests without requiring browser AudioContext.
 */
function buildValidMp3Buffer(stereo: boolean, frameCount = 3): ArrayBuffer {
  // 0xFF 0xFB = MPEG-1, Layer 3, no CRC; 0x90 = 128 kbps, 44.1 kHz, no padding
  // Byte 3: channel mode 0x00 = Stereo (2 ch), 0xC0 = Single channel (Mono)
  const frameSize = 417; // Math.floor(144 * 128000 / 44100)
  const buf = new Uint8Array(frameSize * frameCount);
  const modeByte = stereo ? 0x00 : 0xc0;
  for (let f = 0; f < frameCount; f++) {
    const base = f * frameSize;
    buf[base] = 0xff;
    buf[base + 1] = 0xfb;
    buf[base + 2] = 0x90;
    buf[base + 3] = modeByte;
  }
  return buf.buffer;
}

function measureToneAmplitude(samples: Float32Array, freqHz: number, sampleRate: number): number {
  const n = samples.length;
  if (n === 0) return 0;
  let re = 0;
  let im = 0;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < n; i++) {
    re += samples[i] * Math.cos(omega * i);
    im += samples[i] * Math.sin(omega * i);
  }
  return (2 * Math.sqrt(re * re + im * im)) / n;
}

describe('Importación de archivos de audio (WAV, MP3, FLAC) por canal en C.A.S.E.', () => {
  it('renderiza el ícono de carpeta por canal en CATE 144 y CATSAM 244 con filtro WAV, MP3 y FLAC', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    for (const machineId of ['teac-144', 'tascam-244'] as const) {
      engine.selectMachine(machineId);
      const snap = engine.getSnapshot();
      for (let idx = 0; idx < 4; idx++) {
        const html = renderToStaticMarkup(
          React.createElement(ChannelStrip244, {
            channelIndex: idx,
            state: snap.session.mixer.channels[idx],
            allChannels: snap.session.mixer.channels,
            recordingMode: snap.session.recordingMode,
            availablePhysicalInputs: 2,
            inputMeter: createIdleStageMeterTelemetry(),
            accessInsert: 'bypass',
            overloadLedLit: false,
            isArmedForRec: false,
            isActivelyRecording: false,
            hasRecordedAudio: false,
            hardwareConfig: snap.hardwareConfig,
            onChange: vi.fn(),
            onAccessInsertChange: vi.fn(),
            onImportAudioFile: vi.fn(),
          })
        );
        expect(html).toContain(`data-testid="channel-${idx + 1}-import-folder-btn"`);
        expect(html).toContain('data-icon="windows-folder"');
        expect(html).toContain('.wav,.mp3,.flac');
      }
    }
    engine.dispose();
  });

  it('decodifica archivos reales WAV (24-bit), MP3 (MPEGDecoder y AudioContext) y FLAC (@wasm-audio-decoders/flac) manteniendo separación L/R', async () => {
    const sr = 44100;
    const len = 1024;
    const toneL = new Float32Array(len);
    const toneR = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      toneL[i] = 0.55 * Math.sin((2 * Math.PI * 440 * i) / sr);
      toneR[i] = 0.45 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    }

    // 1. WAV 24-bit Stereo
    const wavBuf = encodePcmWav([toneL, toneR], sr, 24);
    const decodedWav = await decodeAudioFileBuffer({
      arrayBuffer: wavBuf,
      fileName: 'stem_24b.wav',
      mimeType: 'audio/wav',
    });
    expect(decodedWav.format).toBe('wav');
    expect(decodedWav.sampleRate).toBe(44100);
    expect(decodedWav.bitDepth).toBe(24);
    expect(decodedWav.numberOfChannels).toBe(2);
    expect(measureToneAmplitude(decodedWav.channelData[0], 440, sr)).toBeGreaterThan(0.5);
    expect(measureToneAmplitude(decodedWav.channelData[0], 1000, sr)).toBeLessThan(0.02);
    expect(measureToneAmplitude(decodedWav.channelData[1], 1000, sr)).toBeGreaterThan(0.4);
    expect(measureToneAmplitude(decodedWav.channelData[1], 440, sr)).toBeLessThan(0.02);

    // 2. FLAC real decodificado vía WASM incluso sin soporte nativo del navegador
    const flacBuf = buildVerbatimFlacBuffer([toneL, toneR], sr);
    const decodedFlac = await decodeAudioFileBuffer({
      arrayBuffer: flacBuf,
      fileName: 'pista_flac.flac',
      mimeType: 'audio/flac',
      nativeDecoder: {
        decodeAudioData: async () => {
          throw new Error('EncodingError: browser does not support FLAC');
        },
      },
    });
    expect(decodedFlac.format).toBe('flac');
    expect(decodedFlac.sampleRate).toBe(44100);
    expect(decodedFlac.numberOfChannels).toBe(2);
    expect(measureToneAmplitude(decodedFlac.channelData[0], 440, sr)).toBeGreaterThan(0.5);
    expect(measureToneAmplitude(decodedFlac.channelData[0], 1000, sr)).toBeLessThan(0.02);
    expect(measureToneAmplitude(decodedFlac.channelData[1], 1000, sr)).toBeGreaterThan(0.4);
    expect(measureToneAmplitude(decodedFlac.channelData[1], 440, sr)).toBeLessThan(0.02);

    // 3. MP3 real vía MPEGDecoder (sin decodeAudioData nativo) y con decodeAudioData
    const mp3StereoBuf = buildValidMp3Buffer(true, 4);
    const decodedMp3Wasm = await decodeAudioFileBuffer({
      arrayBuffer: mp3StereoBuf,
      fileName: 'demo.mp3',
      mimeType: 'audio/mpeg',
      nativeDecoder: null,
    });
    expect(decodedMp3Wasm.format).toBe('mp3');
    expect(decodedMp3Wasm.sampleRate).toBe(44100);
    expect(decodedMp3Wasm.numberOfChannels).toBe(2);

    const decodedMp3Native = await decodeAudioFileBuffer({
      arrayBuffer: mp3StereoBuf,
      fileName: 'demo_native.mp3',
      mimeType: 'audio/mpeg',
      nativeDecoder: {
        decodeAudioData: async () =>
          ({
            sampleRate: 44100,
            numberOfChannels: 2,
            length: len,
            duration: len / 44100,
            getChannelData: (c: number) => (c === 0 ? toneL : toneR),
            copyFromChannel: vi.fn(),
          } as unknown as AudioBuffer),
      },
    });
    expect(decodedMp3Native.format).toBe('mp3');
    expect(decodedMp3Native.numberOfChannels).toBe(2);
    expect(measureToneAmplitude(decodedMp3Native.channelData[0], 440, sr)).toBeGreaterThan(0.5);
    expect(measureToneAmplitude(decodedMp3Native.channelData[1], 1000, sr)).toBeGreaterThan(0.4);
  });

  it('importa mono directamente en cada canal (CH 1..4) en estándar 48 kHz / 24-bit sin mezclar canales', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    engine.insertNewBlankCassette({ label: 'Mono Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });

    const sr = 44100;
    const len = 8820; // 200 ms @ 44.1 kHz
    const freqs = [220, 330, 550, 880];

    for (let ch = 0; ch < 4; ch++) {
      const mono = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        mono[i] = 0.4 * Math.sin((2 * Math.PI * freqs[ch] * i) / sr);
      }
      const wavBuf = encodePcmWav([mono], sr, 16);
      const file = {
        name: `canal_${ch + 1}.wav`,
        type: 'audio/wav',
        arrayBuffer: async () => wavBuf,
      } as unknown as File;

      const decoded = await engine.decodeAudioFileForChannelImport(file);
      expect(decoded.numberOfChannels).toBe(1);
      expect(engine.hasChannelRecordedAudio(ch as 0 | 1 | 2 | 3)).toBe(false);

      const asset = engine.importDecodedMonoToChannel(ch as 0 | 1 | 2 | 3, decoded);
      expect(asset.originalSampleRate).toBe(44100);
      expect(asset.projectSampleRate).toBe(PROJECT_SAMPLE_RATE);
      expect(asset.bitDepth).toBe(PROJECT_PCM_BIT_DEPTH);
      expect(engine.hasChannelRecordedAudio(ch as 0 | 1 | 2 | 3)).toBe(true);
      expect(engine.getSnapshot().session.mixer.channels[ch].inputSelect).toBe('tape');
      expect(measureToneAmplitude(asset.channelData[0], freqs[ch], PROJECT_SAMPLE_RATE)).toBeGreaterThan(0.35);
    }

    engine.dispose();
  });

  it('importa estéreo con señales distintas en L y R en canales diferentes sin mezclar ni duplicar (ni permitir L===R)', async () => {
    for (const machineId of ['teac-144', 'tascam-244'] as const) {
      const engine = new AudioEngine(undefined, { machineId });
      engine.insertNewBlankCassette({ label: 'Stereo Sep', formulationId: 'tdk-sa', lengthCode: 'C-60' });

      const sr = 48000;
      const len = 48000; // 1.0 s (supera el spin-up de 0.30s del transporte en renderStereoMixdown)
      const leftSig = new Float32Array(len);
      const rightSig = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        leftSig[i] = 0.45 * Math.sin((2 * Math.PI * 350 * i) / sr);
        rightSig[i] = 0.45 * Math.sin((2 * Math.PI * 1100 * i) / sr);
      }

      const wavBuf = encodePcmWav([leftSig, rightSig], sr, 24);
      const file = {
        name: 'guitarra_synth_stereo.wav',
        type: 'audio/wav',
        arrayBuffer: async () => wavBuf,
      } as unknown as File;
      const decoded = await engine.decodeAudioFileForChannelImport(file);
      expect(decoded.numberOfChannels).toBe(2);

      // No debe permitir asignar L y R al mismo canal
      const sameErr = engine.importDecodedStereoToChannels(0, 0, decoded);
      expect(sameErr.ok).toBe(false);
      expect(engine.hasChannelRecordedAudio(0)).toBe(false);

      // Asignar L -> CH 1 (idx 0) y R -> CH 3 (idx 2)
      const res = engine.importDecodedStereoToChannels(0, 2, decoded);
      expect(res.ok).toBe(true);
      expect(engine.hasChannelRecordedAudio(0)).toBe(true);
      expect(engine.hasChannelRecordedAudio(1)).toBe(false);
      expect(engine.hasChannelRecordedAudio(2)).toBe(true);
      expect(engine.hasChannelRecordedAudio(3)).toBe(false);

      // Verificar separación total en mixdown normal de CASE (aislando CH1 vs CH3)
      const chs = engine.getSnapshot().session.mixer.channels;
      engine.setMasterFader(0.8);

      // Medir salida de CH1 únicamente
      engine.updateChannel(0, { ...chs[0], inputSelect: 'tape', fader: 0.75, pan: 0 });
      engine.updateChannel(1, { ...chs[1], inputSelect: 'off', fader: 0 });
      engine.updateChannel(2, { ...chs[2], inputSelect: 'off', fader: 0 });
      engine.updateChannel(3, { ...chs[3], inputSelect: 'off', fader: 0 });
      const mixOnlyCh1 = engine.renderStereoMixdown('Solo CH1 L');
      const mixBuf1 = await mixOnlyCh1.wavBlob.arrayBuffer();
      const parsedMix1 = parseWavPcmBuffer(mixBuf1)!;
      const sliceCh1 = parsedMix1.channelData[0].subarray(4000, 24000);
      const ch1Wanted = measureToneAmplitude(sliceCh1, 350, sr);
      const ch1Unwanted = measureToneAmplitude(sliceCh1, 1100, sr);
      expect(ch1Wanted).toBeGreaterThan(0.015);
      expect(ch1Unwanted).toBeLessThan(0.002);
      expect(ch1Wanted).toBeGreaterThan(ch1Unwanted * 10);

      // Medir salida de CH3 únicamente
      engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], inputSelect: 'off', fader: 0 });
      engine.updateChannel(2, { ...engine.getSnapshot().session.mixer.channels[2], inputSelect: 'tape', fader: 0.75, pan: 0 });
      const mixOnlyCh3 = engine.renderStereoMixdown('Solo CH3 R');
      const mixBuf3 = await mixOnlyCh3.wavBlob.arrayBuffer();
      const parsedMix3 = parseWavPcmBuffer(mixBuf3)!;
      const sliceCh3 = parsedMix3.channelData[0].subarray(4000, 24000);
      const ch3Wanted = measureToneAmplitude(sliceCh3, 1100, sr);
      const ch3Unwanted = measureToneAmplitude(sliceCh3, 350, sr);
      expect(ch3Wanted).toBeGreaterThan(0.015);
      expect(ch3Unwanted).toBeLessThan(0.002);
      expect(ch3Wanted).toBeGreaterThan(ch3Unwanted * 10);

      engine.dispose();
    }
  });

  it('el diálogo estéreo muestra el texto exacto, bloquea L===R, advierte reemplazo de canales con audio y cancelar no modifica ningún canal', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({ label: 'Cancel Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });

    // Pregrabar CH 1 y CH 2 con contenido previo
    const origTone = new Float32Array(4800).fill(0.25);
    const origAsset1 = engine.importFloat32ToTrack(0, origTone, 48000, 'Original CH1');
    const origAsset2 = engine.importFloat32ToTrack(1, origTone, 48000, 'Original CH2');

    // Decodificar nuevo archivo estéreo sin confirmar aún
    const stereoFileBuf = encodePcmWav(
      [new Float32Array(2400).fill(0.6), new Float32Array(2400).fill(-0.6)],
      48000,
      24
    );
    const decodedStereo = await decodeAudioFileBuffer({
      arrayBuffer: stereoFileBuf,
      fileName: 'nuevo_stereo.wav',
      mimeType: 'audio/wav',
    });

    // Renderizar diálogo abierto desde CH 1 con CH 2 seleccionado como destino de R
    const htmlStereo = renderToStaticMarkup(
      React.createElement(AudioImportAssignmentDialog, {
        state: {
          mode: 'stereo',
          leftChannel: 1,
          rightChannel: 2,
          decoded: decodedStereo,
        },
        tracksHasAudio: [
          engine.hasChannelRecordedAudio(0),
          engine.hasChannelRecordedAudio(1),
          engine.hasChannelRecordedAudio(2),
          engine.hasChannelRecordedAudio(3),
        ],
        onSelectRightChannel: vi.fn(),
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      })
    );

    expect(htmlStereo).toContain(
      'El canal L se abrirá en CH 1. ¿En qué canal querés abrir el canal R?'
    );
    expect(htmlStereo).toContain('data-testid="stereo-r-target-ch-1"');
    expect(htmlStereo).toContain('disabled=""'); // CH 1 deshabilitado para R
    expect(htmlStereo).toContain('data-testid="stereo-r-target-ch-2"');
    expect(htmlStereo).toContain('data-testid="stereo-r-target-ch-3"');
    expect(htmlStereo).toContain('data-testid="stereo-r-target-ch-4"');
    expect(htmlStereo).toContain('data-testid="audio-import-overwrite-warning"');
    expect(htmlStereo).toContain('CH 1 (canal L) y CH 2 (canal R)');
    expect(htmlStereo).toContain('Reemplazar e importar');

    // Al cancelar (no llamar importDecodedStereoToChannels), CH1 y CH2 conservan intactos sus assets originales
    expect(engine.getSnapshot().session.tracks[0].recordings[0].recordedAtIso).toBeDefined();
    expect(engine.getSnapshot().session.sourceAssets?.[origAsset1.id]?.label).toBe('Original CH1');
    expect(engine.getSnapshot().session.sourceAssets?.[origAsset2.id]?.label).toBe('Original CH2');

    // También probar diálogo de advertencia de reemplazo mono
    const monoBuf = encodePcmWav([new Float32Array(2400).fill(0.5)], 48000, 16);
    const decodedMono = await decodeAudioFileBuffer({
      arrayBuffer: monoBuf,
      fileName: 'reemplazo_mono.wav',
      mimeType: 'audio/wav',
    });
    const htmlMonoOverwrite = renderToStaticMarkup(
      React.createElement(AudioImportAssignmentDialog, {
        state: {
          mode: 'mono-overwrite',
          targetChannel: 1,
          decoded: decodedMono,
        },
        tracksHasAudio: [true, true, false, false],
        onSelectRightChannel: vi.fn(),
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(htmlMonoOverwrite).toContain('Reemplazar audio en CH 1');
    expect(htmlMonoOverwrite).toContain('ya contiene audio grabado');
    expect(htmlMonoOverwrite).toContain('Cancelar');

    engine.dispose();
  });

  it('reemplaza completamente la pista previa sin dejar restos posteriores y rechaza formatos no admitidos', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    engine.insertNewBlankCassette({ label: 'Overwrite Tail', formulationId: 'tdk-sa', lengthCode: 'C-60' });

    // Grabación previa larga (1 segundo @ 48 kHz) en CH 1
    const longTone = new Float32Array(48000);
    for (let i = 0; i < longTone.length; i++) longTone[i] = 0.4 * Math.sin((2 * Math.PI * 300 * i) / 48000);
    engine.importFloat32ToTrack(0, longTone, 48000, 'Largo previo');
    expect(engine.getSnapshot().session.tracks[0].recordings.length).toBe(1);

    // Reemplazo con archivo mono más corto (0.1 segundo = 4800 muestras)
    const shortTone = new Float32Array(4800).fill(0.2);
    const shortWav = encodePcmWav([shortTone], 48000, 24);
    const decodedShort = await decodeAudioFileBuffer({
      arrayBuffer: shortWav,
      fileName: 'corto.wav',
      mimeType: 'audio/wav',
    });
    engine.importDecodedMonoToChannel(0, decodedShort);

    expect(engine.getSnapshot().session.tracks[0].recordings.length).toBe(1);
    const tailSamples = new Float32Array(4000);
    (engine as unknown as { tape: { readBlock: (t: number, s: number, dst: Float32Array, c: number) => void } }).tape.readBlock(
      0,
      20000,
      tailSamples,
      4000
    );
    expect(tailSamples.every((v) => v === 0)).toBe(true);

    await expect(
      decodeAudioFileBuffer({
        arrayBuffer: new Uint8Array([0x00, 0x01, 0x02, 0x03]).buffer,
        fileName: 'notas.txt',
        mimeType: 'text/plain',
      })
    ).rejects.toThrow('Formato no compatible');

    engine.dispose();
  });
});

