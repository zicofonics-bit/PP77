import { FLACDecoder } from '@wasm-audio-decoders/flac';
import { MPEGDecoder } from 'mpg123-decoder';

export type SupportedImportAudioFormat = 'wav' | 'mp3' | 'flac';

export interface DecodedAudioFile {
  fileName: string;
  format: SupportedImportAudioFormat;
  sampleRate: number;
  bitDepth: number;
  numberOfChannels: number;
  /** Independent per-channel float32 samples (-1..+1). Never mixed or duplicated across channels. */
  channelData: Float32Array[];
}

export interface AudioBufferDecodeCapable {
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBuffer>;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  if (offset + length > bytes.length) return '';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function hasMp3FrameSync(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length - 3, 4096);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0xff && (bytes[i + 1] & 0xe0) === 0xe0) {
      const versionBits = (bytes[i + 1] >> 3) & 0x03;
      const layerBits = (bytes[i + 1] >> 1) & 0x03;
      const bitrateIdx = (bytes[i + 2] >> 4) & 0x0f;
      const sampleRateIdx = (bytes[i + 2] >> 2) & 0x03;
      if (versionBits !== 1 && layerBits !== 0 && bitrateIdx !== 0x0f && sampleRateIdx !== 0x03) {
        return true;
      }
    }
  }
  return false;
}

export function detectSupportedAudioFormat(
  bytes: Uint8Array,
  fileName = '',
  mimeType = ''
): SupportedImportAudioFormat | null {
  // 1. Magic-byte detection (authoritative)
  if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WAVE') {
    return 'wav';
  }
  if (bytes.length >= 4 && readAscii(bytes, 0, 4) === 'fLaC') {
    return 'flac';
  }
  if ((bytes.length >= 3 && readAscii(bytes, 0, 3) === 'ID3') || hasMp3FrameSync(bytes)) {
    return 'mp3';
  }

  // 2. Fallback to file extension or MIME type
  const lowerName = fileName.trim().toLowerCase();
  const lowerMime = mimeType.trim().toLowerCase();
  if (lowerName.endsWith('.wav') || lowerMime.includes('wav') || lowerMime.includes('wave')) {
    return 'wav';
  }
  if (lowerName.endsWith('.flac') || lowerMime.includes('flac')) {
    return 'flac';
  }
  if (lowerName.endsWith('.mp3') || lowerMime === 'audio/mpeg' || lowerMime.includes('mp3')) {
    return 'mp3';
  }
  return null;
}

/**
 * Pure PCM / IEEE-float RIFF WAVE decoder.
 * Preserves full 16/24/32-bit resolution and keeps every channel completely independent.
 */
export function parseWavPcmBuffer(
  arrayBuffer: ArrayBuffer,
  fileName = 'audio.wav'
): DecodedAudioFile | null {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength < 12 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
    return null;
  }

  const dv = new DataView(arrayBuffer);
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let blockAlign = 0;
  let validBitsPerSample = 0;
  let extensibleSubFormat = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = dv.getUint32(offset + 4, true);
    const bodyOffset = offset + 8;
    const availableBody = Math.max(0, bytes.byteLength - bodyOffset);
    const clampedSize = Math.min(chunkSize, availableBody);

    if (chunkId === 'fmt ' && clampedSize >= 16) {
      audioFormat = dv.getUint16(bodyOffset, true);
      numChannels = dv.getUint16(bodyOffset + 2, true);
      sampleRate = dv.getUint32(bodyOffset + 4, true);
      blockAlign = dv.getUint16(bodyOffset + 12, true);
      bitsPerSample = dv.getUint16(bodyOffset + 14, true);
      if (audioFormat === 0xfffe && clampedSize >= 40) {
        validBitsPerSample = dv.getUint16(bodyOffset + 18, true);
        extensibleSubFormat = dv.getUint16(bodyOffset + 24, true);
      }
    } else if (chunkId === 'data' && dataOffset < 0) {
      dataOffset = bodyOffset;
      dataSize = clampedSize;
    }

    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = bodyOffset + paddedSize;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  const effectiveFormat = audioFormat === 0xfffe ? extensibleSubFormat : audioFormat;
  if (
    dataOffset < 0 ||
    numChannels < 1 ||
    sampleRate <= 0 ||
    (effectiveFormat !== 1 && effectiveFormat !== 3)
  ) {
    return null;
  }

  const bytesPerSample = Math.ceil(bitsPerSample / 8);
  const frameSize = blockAlign > 0 ? blockAlign : bytesPerSample * numChannels;
  if (frameSize <= 0 || bytesPerSample <= 0) return null;

  const totalFrames = Math.floor(dataSize / frameSize);
  const channelData = Array.from({ length: numChannels }, () => new Float32Array(totalFrames));

  for (let frame = 0; frame < totalFrames; frame++) {
    const frameBase = dataOffset + frame * frameSize;
    for (let ch = 0; ch < numChannels; ch++) {
      const samplePos = frameBase + ch * bytesPerSample;
      let val = 0;
      if (effectiveFormat === 3) {
        if (bitsPerSample === 32) {
          val = dv.getFloat32(samplePos, true);
        } else if (bitsPerSample === 64) {
          val = dv.getFloat64(samplePos, true);
        } else {
          return null;
        }
      } else {
        // effectiveFormat === 1 (integer PCM)
        if (bitsPerSample === 8) {
          val = (dv.getUint8(samplePos) - 128) / 128;
        } else if (bitsPerSample === 16) {
          val = dv.getInt16(samplePos, true) / 32768;
        } else if (bitsPerSample === 24) {
          const b0 = bytes[samplePos];
          const b1 = bytes[samplePos + 1];
          const b2 = bytes[samplePos + 2];
          let signed = b0 | (b1 << 8) | (b2 << 16);
          if (signed & 0x800000) signed |= ~0xffffff;
          val = signed / 8388608;
        } else if (bitsPerSample === 32) {
          val = dv.getInt32(samplePos, true) / 2147483648;
        } else {
          return null;
        }
      }
      channelData[ch][frame] = Number.isFinite(val) ? val : 0;
    }
  }

  return {
    fileName,
    format: 'wav',
    sampleRate,
    bitDepth: validBitsPerSample > 0 ? validBitsPerSample : bitsPerSample,
    numberOfChannels: numChannels,
    channelData,
  };
}

export async function decodeFlacBuffer(
  arrayBuffer: ArrayBuffer,
  fileName = 'audio.flac'
): Promise<DecodedAudioFile> {
  const decoder = new FLACDecoder();
  await decoder.ready;
  try {
    const decoded = await decoder.decodeFile(new Uint8Array(arrayBuffer));
    if (!decoded || decoded.samplesDecoded <= 0 || !decoded.channelData || decoded.channelData.length === 0) {
      const errMsg =
        decoded?.errors?.map((e) => e.message).filter(Boolean).join('; ') ||
        'Archivo FLAC vacío o corrupto';
      throw new Error(`No se pudo decodificar el archivo FLAC "${fileName}": ${errMsg}`);
    }
    const channels = decoded.channelData.map((ch) => new Float32Array(ch));
    return {
      fileName,
      format: 'flac',
      sampleRate: decoded.sampleRate,
      bitDepth: decoded.bitDepth || 24,
      numberOfChannels: channels.length,
      channelData: channels,
    };
  } finally {
    decoder.free();
  }
}

export async function decodeMp3Buffer(
  arrayBuffer: ArrayBuffer,
  fileName = 'audio.mp3',
  nativeDecoder?: AudioBufferDecodeCapable | null
): Promise<DecodedAudioFile> {
  if (nativeDecoder && typeof nativeDecoder.decodeAudioData === 'function') {
    try {
      const copy = arrayBuffer.slice(0);
      const audioBuf = await nativeDecoder.decodeAudioData(copy);
      if (audioBuf && audioBuf.length > 0 && audioBuf.numberOfChannels >= 1) {
        const channels: Float32Array[] = [];
        for (let c = 0; c < audioBuf.numberOfChannels; c++) {
          channels.push(new Float32Array(audioBuf.getChannelData(c)));
        }
        return {
          fileName,
          format: 'mp3',
          sampleRate: audioBuf.sampleRate,
          bitDepth: 24,
          numberOfChannels: channels.length,
          channelData: channels,
        };
      }
    } catch {
      // Fallback to deterministic WASM MP3 decoder below
    }
  }

  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const decoded = decoder.decode(new Uint8Array(arrayBuffer));
    if (!decoded || decoded.samplesDecoded <= 0 || decoded.channelData.length === 0) {
      const errMsg =
        decoded?.errors?.map((e) => e.message).filter(Boolean).join('; ') ||
        'Archivo MP3 vacío o corrupto';
      throw new Error(`No se pudo decodificar el archivo MP3 "${fileName}": ${errMsg}`);
    }
    const channels = decoded.channelData.map((ch) => new Float32Array(ch));
    return {
      fileName,
      format: 'mp3',
      sampleRate: decoded.sampleRate,
      bitDepth: 24,
      numberOfChannels: channels.length,
      channelData: channels,
    };
  } finally {
    decoder.free();
  }
}

export async function decodeAudioFileBuffer(params: {
  arrayBuffer: ArrayBuffer;
  fileName: string;
  mimeType?: string;
  nativeDecoder?: AudioBufferDecodeCapable | null;
}): Promise<DecodedAudioFile> {
  const bytes = new Uint8Array(params.arrayBuffer);
  const format = detectSupportedAudioFormat(bytes, params.fileName, params.mimeType);
  if (!format) {
    throw new Error(
      `Formato no compatible para "${params.fileName}". Seleccioná un archivo WAV, MP3 o FLAC.`
    );
  }

  if (format === 'flac') {
    return decodeFlacBuffer(params.arrayBuffer, params.fileName);
  }

  if (format === 'mp3') {
    return decodeMp3Buffer(params.arrayBuffer, params.fileName, params.nativeDecoder);
  }

  // WAV: try lossless PCM/IEEE-Float parser first, then fallback to AudioContext.decodeAudioData for compressed WAV codecs
  const pcmParsed = parseWavPcmBuffer(params.arrayBuffer, params.fileName);
  if (pcmParsed) {
    if (pcmParsed.channelData[0].length === 0) {
      throw new Error(`El archivo WAV "${params.fileName}" no contiene muestras de audio.`);
    }
    return pcmParsed;
  }

  if (params.nativeDecoder && typeof params.nativeDecoder.decodeAudioData === 'function') {
    const audioBuf = await params.nativeDecoder.decodeAudioData(params.arrayBuffer.slice(0));
    if (audioBuf && audioBuf.length > 0 && audioBuf.numberOfChannels >= 1) {
      const channels: Float32Array[] = [];
      for (let c = 0; c < audioBuf.numberOfChannels; c++) {
        channels.push(new Float32Array(audioBuf.getChannelData(c)));
      }
      return {
        fileName: params.fileName,
        format: 'wav',
        sampleRate: audioBuf.sampleRate,
        bitDepth: 24,
        numberOfChannels: channels.length,
        channelData: channels,
      };
    }
  }

  throw new Error(`No se pudo decodificar el archivo WAV "${params.fileName}".`);
}
