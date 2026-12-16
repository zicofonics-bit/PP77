import { createMp3Encoder } from 'wasm-media-encoders';

export type SupportedMp3Bitrate = 128 | 160 | 192 | 224 | 256 | 320;
export type SupportedMp3Mode = 'cbr' | 'vbr';

export interface Mp3MetadataOptions {
  projectName?: string;
  mixName?: string;
  artist?: string;
  album?: string;
  versionNumber?: number;
  exportDateIso?: string;
  comments?: string;
}

export interface EncodeMp3Options {
  mode?: SupportedMp3Mode;
  bitrateKbps?: SupportedMp3Bitrate;
  vbrQuality?: number; // 0 (highest) .. 9 (lowest)
  metadata?: Mp3MetadataOptions;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

function encodeId3v2TextFrame(frameId: string, text: string): Uint8Array {
  const textBytes = new TextEncoder().encode(text);
  // UTF-8 encoding byte (0x03) + textBytes
  const payloadSize = 1 + textBytes.length;
  const out = new Uint8Array(10 + payloadSize);
  for (let i = 0; i < 4; i++) out[i] = frameId.charCodeAt(i) & 0xff;
  const view = new DataView(out.buffer);
  view.setUint32(4, payloadSize, false); // big-endian ID3v2.3 frame size
  out[10] = 0x03; // UTF-8
  out.set(textBytes, 11);
  return out;
}

function encodeId3v2TxxxFrame(description: string, value: string): Uint8Array {
  const utf8 = new TextEncoder();
  const descBytes = utf8.encode(description);
  const valBytes = utf8.encode(value);
  const payloadSize = 1 + descBytes.length + 1 + valBytes.length;
  const out = new Uint8Array(10 + payloadSize);
  out[0] = 'T'.charCodeAt(0);
  out[1] = 'X'.charCodeAt(0);
  out[2] = 'X'.charCodeAt(0);
  out[3] = 'X'.charCodeAt(0);
  const view = new DataView(out.buffer);
  view.setUint32(4, payloadSize, false);
  out[10] = 0x03;
  out.set(descBytes, 11);
  out[11 + descBytes.length] = 0x00;
  out.set(valBytes, 12 + descBytes.length);
  return out;
}

function encodeId3v2CommentFrame(comment: string): Uint8Array {
  const textBytes = new TextEncoder().encode(comment);
  // encoding(1) + lang 'eng'(3) + short desc '' + 0x00(1) + text
  const payloadSize = 1 + 3 + 1 + textBytes.length;
  const out = new Uint8Array(10 + payloadSize);
  out[0] = 'C'.charCodeAt(0);
  out[1] = 'O'.charCodeAt(0);
  out[2] = 'M'.charCodeAt(0);
  out[3] = 'M'.charCodeAt(0);
  const view = new DataView(out.buffer);
  view.setUint32(4, payloadSize, false);
  out[10] = 0x03;
  out[11] = 'e'.charCodeAt(0);
  out[12] = 'n'.charCodeAt(0);
  out[13] = 'g'.charCodeAt(0);
  out[14] = 0x00;
  out.set(textBytes, 15);
  return out;
}

function buildId3v23Tag(meta?: Mp3MetadataOptions): Uint8Array {
  if (!meta) return new Uint8Array(0);
  const frames: Uint8Array[] = [];
  if (meta.mixName) frames.push(encodeId3v2TextFrame('TIT2', meta.mixName));
  if (meta.artist) frames.push(encodeId3v2TextFrame('TPE1', meta.artist));
  if (meta.album) frames.push(encodeId3v2TextFrame('TALB', meta.album));
  if (meta.exportDateIso) frames.push(encodeId3v2TextFrame('TYER', meta.exportDateIso.slice(0, 4)));
  if (meta.comments) frames.push(encodeId3v2CommentFrame(meta.comments));
  if (meta.projectName) frames.push(encodeId3v2TxxxFrame('PROJECT', meta.projectName));
  if (meta.versionNumber !== undefined) {
    frames.push(encodeId3v2TxxxFrame('VERSION', String(meta.versionNumber)));
  }
  frames.push(encodeId3v2TextFrame('TSSE', 'C.A.S.E. LAME MP3 Encoder'));

  if (frames.length === 0) return new Uint8Array(0);
  const bodySize = frames.reduce((acc, f) => acc + f.length, 0);
  const tag = new Uint8Array(10 + bodySize);
  tag[0] = 'I'.charCodeAt(0);
  tag[1] = 'D'.charCodeAt(0);
  tag[2] = '3'.charCodeAt(0);
  tag[3] = 3; // ID3v2.3
  tag[4] = 0;
  tag[5] = 0;
  // Synchsafe 28-bit size
  tag[6] = (bodySize >> 21) & 0x7f;
  tag[7] = (bodySize >> 14) & 0x7f;
  tag[8] = (bodySize >> 7) & 0x7f;
  tag[9] = bodySize & 0x7f;

  let off = 10;
  for (const f of frames) {
    tag.set(f, off);
    off += f.length;
  }
  return tag;
}

/**
 * Encodes stereo/mono Float32Array audio into a standard MP3 stream using LAME compiled to WebAssembly,
 * supporting both CBR (128..320 kbps) and VBR (quality 0..9) plus ID3v2.3 metadata tags.
 */
export async function encodeMp3(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: EncodeMp3Options = {}
): Promise<Uint8Array> {
  if (options.signal?.aborted) {
    throw typeof DOMException !== 'undefined'
      ? new DOMException('Codificación MP3 cancelada por el usuario.', 'AbortError')
      : Object.assign(new Error('Codificación MP3 cancelada por el usuario.'), { name: 'AbortError' });
  }
  const numChannels = Math.max(1, Math.min(2, channels.length)) as 1 | 2;
  const left = channels[0] ?? new Float32Array(0);
  const right = numChannels > 1 ? (channels[1] ?? left) : left;
  const cleanRate = Math.round(sampleRate) === 44100 ? 44100 : 48000;

  const mode: SupportedMp3Mode = options.mode ?? 'cbr';
  const bitrate: SupportedMp3Bitrate = options.bitrateKbps ?? 320;
  const vbrQuality = Math.max(0, Math.min(9.5, options.vbrQuality ?? 2));

  const encoder = await createMp3Encoder();
  if (options.signal?.aborted) {
    throw typeof DOMException !== 'undefined'
      ? new DOMException('Codificación MP3 cancelada por el usuario.', 'AbortError')
      : Object.assign(new Error('Codificación MP3 cancelada por el usuario.'), { name: 'AbortError' });
  }
  if (mode === 'vbr') {
    encoder.configure({
      channels: numChannels,
      sampleRate: cleanRate,
      outputSampleRate: cleanRate,
      vbrQuality,
    });
  } else {
    encoder.configure({
      channels: numChannels,
      sampleRate: cleanRate,
      outputSampleRate: cleanRate,
      bitrate,
    });
  }

  const chunks: Uint8Array[] = [];
  const id3Tag = buildId3v23Tag(options.metadata);
  if (id3Tag.length > 0) {
    chunks.push(id3Tag);
  }

  // Clamp inputs to [-1, 1] and feed in blocks to keep WASM heap usage small
  const blockSize = 1152 * 16;
  const clampBufL = new Float32Array(blockSize);
  const clampBufR = numChannels === 2 ? new Float32Array(blockSize) : null;
  let blocksSinceYield = 0;

  for (let offset = 0; offset < left.length; offset += blockSize) {
    if (options.signal?.aborted) {
      throw typeof DOMException !== 'undefined'
        ? new DOMException('Codificación MP3 cancelada por el usuario.', 'AbortError')
        : Object.assign(new Error('Codificación MP3 cancelada por el usuario.'), { name: 'AbortError' });
    }
    const len = Math.min(blockSize, left.length - offset);
    for (let i = 0; i < len; i++) {
      clampBufL[i] = Math.max(-1, Math.min(1, left[offset + i]));
    }
    if (numChannels === 2 && clampBufR) {
      for (let i = 0; i < len; i++) {
        clampBufR[i] = Math.max(-1, Math.min(1, right[offset + i]));
      }
      const out = encoder.encode([clampBufL.subarray(0, len), clampBufR.subarray(0, len)]);
      if (out.length > 0) chunks.push(new Uint8Array(out));
    } else {
      const out = encoder.encode([clampBufL.subarray(0, len)]);
      if (out.length > 0) chunks.push(new Uint8Array(out));
    }

    blocksSinceYield++;
    const progress = Math.min(0.95, (offset + len) / Math.max(1, left.length));
    options.onProgress?.(progress);
    if (blocksSinceYield >= 4 && offset + len < left.length) {
      blocksSinceYield = 0;
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }

  if (options.signal?.aborted) {
    throw typeof DOMException !== 'undefined'
      ? new DOMException('Codificación MP3 cancelada por el usuario.', 'AbortError')
      : Object.assign(new Error('Codificación MP3 cancelada por el usuario.'), { name: 'AbortError' });
  }
  const tail = encoder.finalize();
  if (tail.length > 0) {
    chunks.push(new Uint8Array(tail));
  }
  options.onProgress?.(1);

  const totalBytes = chunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Uint8Array(totalBytes);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }
  return merged;
}
