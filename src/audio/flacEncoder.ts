export type SupportedFlacBitDepth = 16 | 24;

export interface FlacMetadataOptions {
  projectName?: string;
  mixName?: string;
  artist?: string;
  album?: string;
  versionNumber?: number;
  exportDateIso?: string;
  comments?: string;
}

export interface EncodeFlacOptions {
  bitDepth?: SupportedFlacBitDepth;
  compressionLevel?: number; // 0..8
  dither?: boolean;
  metadata?: FlacMetadataOptions;
}

// ---- CRC-8 (polynomial 0x07) & CRC-16 (polynomial 0x8005) tables ----

const CRC8_TABLE = new Uint8Array(256);
const CRC16_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c8 = i;
  let c16 = i << 8;
  for (let b = 0; b < 8; b++) {
    c8 = (c8 & 0x80) !== 0 ? ((c8 << 1) ^ 0x07) & 0xff : (c8 << 1) & 0xff;
    c16 = (c16 & 0x8000) !== 0 ? ((c16 << 1) ^ 0x8005) & 0xffff : (c16 << 1) & 0xffff;
  }
  CRC8_TABLE[i] = c8;
  CRC16_TABLE[i] = c16;
}

function computeCrc8(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = CRC8_TABLE[crc ^ bytes[i]];
  }
  return crc;
}

function computeCrc16(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = ((crc << 8) ^ CRC16_TABLE[((crc >> 8) ^ bytes[i]) & 0xff]) & 0xffff;
  }
  return crc;
}

// ---- Streaming RFC 1321 MD5 for FLAC STREAMINFO ----

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

class Md5Hasher {
  private a = 0x67452301;
  private b = 0xefcdab89;
  private c = 0x98badcfe;
  private d = 0x10325476;
  private buf = new Uint8Array(64);
  private bufLen = 0;
  private totalBytes = 0;

  public update(data: Uint8Array, len = data.length): void {
    let off = 0;
    this.totalBytes += len;
    if (this.bufLen > 0) {
      const take = Math.min(64 - this.bufLen, len);
      this.buf.set(data.subarray(0, take), this.bufLen);
      this.bufLen += take;
      off += take;
      if (this.bufLen === 64) {
        this.processBlock(this.buf, 0);
        this.bufLen = 0;
      }
    }
    while (off + 64 <= len) {
      this.processBlock(data, off);
      off += 64;
    }
    if (off < len) {
      this.buf.set(data.subarray(off, len), 0);
      this.bufLen = len - off;
    }
  }

  private processBlock(blk: Uint8Array, off: number): void {
    const M = new Uint32Array(16);
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      M[i] = (blk[j] | (blk[j + 1] << 8) | (blk[j + 2] << 16) | (blk[j + 3] << 24)) >>> 0;
    }
    let A = this.a;
    let B = this.b;
    let C = this.c;
    let D = this.d;
    for (let i = 0; i < 64; i++) {
      let F = 0;
      let g = 0;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const sum = (A + (F >>> 0) + MD5_K[i] + M[g]) >>> 0;
      const rot = MD5_S[i];
      const rotated = ((sum << rot) | (sum >>> (32 - rot))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotated) >>> 0;
    }
    this.a = (this.a + A) >>> 0;
    this.b = (this.b + B) >>> 0;
    this.c = (this.c + C) >>> 0;
    this.d = (this.d + D) >>> 0;
  }

  public digest(): Uint8Array {
    const bitLenLo = (this.totalBytes * 8) >>> 0;
    const bitLenHi = Math.floor((this.totalBytes * 8) / 0x100000000) >>> 0;
    const pad = new Uint8Array(128);
    pad[0] = 0x80;
    const rem = (this.bufLen + 1) % 64;
    const zeroLen = rem <= 56 ? 56 - rem : 120 - rem;
    const lenOff = 1 + zeroLen;
    const view = new DataView(pad.buffer);
    view.setUint32(lenOff, bitLenLo, true);
    view.setUint32(lenOff + 4, bitLenHi, true);
    this.update(pad, lenOff + 8);

    const out = new Uint8Array(16);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, this.a, true);
    outView.setUint32(4, this.b, true);
    outView.setUint32(8, this.c, true);
    outView.setUint32(12, this.d, true);
    return out;
  }
}

// ---- BitWriter ----

class BitWriter {
  private buf = new Uint8Array(32768);
  private bytePos = 0;
  private bitAcc = 0;
  private bitCount = 0;

  private ensure(extraBytes: number): void {
    if (this.bytePos + extraBytes >= this.buf.length) {
      const next = new Uint8Array(Math.max(this.buf.length * 2, this.bytePos + extraBytes + 4096));
      next.set(this.buf.subarray(0, this.bytePos), 0);
      this.buf = next;
    }
  }

  public get lengthBytes(): number {
    return this.bytePos;
  }

  public get bufferRef(): Uint8Array {
    return this.buf;
  }

  public writeBits(val: number, bits: number): void {
    // Support up to 32 unsigned bits safely via float math
    let remaining = bits;
    while (remaining > 0) {
      const space = 8 - this.bitCount;
      const take = Math.min(space, remaining);
      const shift = remaining - take;
      const chunk = Math.floor(val / Math.pow(2, shift)) & ((1 << take) - 1);
      this.bitAcc = (this.bitAcc << take) | chunk;
      this.bitCount += take;
      remaining -= take;
      if (this.bitCount === 8) {
        this.ensure(4);
        this.buf[this.bytePos++] = this.bitAcc & 0xff;
        this.bitAcc = 0;
        this.bitCount = 0;
      }
    }
  }

  public writeSignedBits(val: number, bits: number): void {
    const mod = Math.pow(2, bits);
    const unsigned = val < 0 ? mod + val : val;
    this.writeBits(unsigned, bits);
  }

  public writeByte(b: number): void {
    if (this.bitCount === 0) {
      this.ensure(4);
      this.buf[this.bytePos++] = b & 0xff;
    } else {
      this.writeBits(b & 0xff, 8);
    }
  }

  public writeBytes(src: Uint8Array): void {
    for (let i = 0; i < src.length; i++) {
      this.writeByte(src[i]);
    }
  }

  public writeUnaryZeros(zeros: number): void {
    let rem = zeros;
    while (rem >= 8) {
      this.writeBits(0, 8);
      rem -= 8;
    }
    if (rem > 0) {
      this.writeBits(0, rem);
    }
    this.writeBits(1, 1);
  }

  public alignToByte(): void {
    if (this.bitCount > 0) {
      this.writeBits(0, 8 - this.bitCount);
    }
  }

  public writeUtf8Uint(n: number): void {
    if (n < 0x80) {
      this.writeByte(n);
    } else if (n < 0x800) {
      this.writeByte(0xc0 | (n >>> 6));
      this.writeByte(0x80 | (n & 0x3f));
    } else if (n < 0x10000) {
      this.writeByte(0xe0 | (n >>> 12));
      this.writeByte(0x80 | ((n >>> 6) & 0x3f));
      this.writeByte(0x80 | (n & 0x3f));
    } else if (n < 0x200000) {
      this.writeByte(0xf0 | (n >>> 18));
      this.writeByte(0x80 | ((n >>> 12) & 0x3f));
      this.writeByte(0x80 | ((n >>> 6) & 0x3f));
      this.writeByte(0x80 | (n & 0x3f));
    } else {
      const hi = Math.floor(n / 0x1000000);
      this.writeByte(0xf8 | (hi & 0x03));
      this.writeByte(0x80 | ((n >>> 18) & 0x3f));
      this.writeByte(0x80 | ((n >>> 12) & 0x3f));
      this.writeByte(0x80 | ((n >>> 6) & 0x3f));
      this.writeByte(0x80 | (n & 0x3f));
    }
  }

  public toUint8Array(): Uint8Array {
    this.alignToByte();
    return this.buf.slice(0, this.bytePos);
  }
}

function zigzagEncode(v: number): number {
  return v >= 0 ? v * 2 : -v * 2 - 1;
}

function createDitherPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const u1 = state / 0x100000000;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const u2 = state / 0x100000000;
    return u1 - u2;
  };
}

function buildVorbisCommentPayload(meta?: FlacMetadataOptions): Uint8Array {
  const utf8 = new TextEncoder();
  const vendor = utf8.encode('C.A.S.E. FLAC Lossless Encoder');
  const comments: string[] = [];
  if (meta?.mixName) comments.push(`TITLE=${meta.mixName}`);
  if (meta?.artist) comments.push(`ARTIST=${meta.artist}`);
  if (meta?.album) comments.push(`ALBUM=${meta.album}`);
  if (meta?.projectName) comments.push(`PROJECT=${meta.projectName}`);
  if (meta?.versionNumber !== undefined) comments.push(`VERSION=${meta.versionNumber}`);
  if (meta?.exportDateIso) comments.push(`DATE=${meta.exportDateIso.slice(0, 10)}`);
  if (meta?.comments) comments.push(`COMMENT=${meta.comments}`);

  const encodedComments = comments.map((c) => utf8.encode(c));
  const totalBytes =
    4 + vendor.length + 4 + encodedComments.reduce((acc, c) => acc + 4 + c.length, 0);
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, vendor.length, true);
  out.set(vendor, 4);
  let off = 4 + vendor.length;
  view.setUint32(off, encodedComments.length, true);
  off += 4;
  for (const c of encodedComments) {
    view.setUint32(off, c.length, true);
    off += 4;
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function estimateSubframeFixedOrder(
  samples: Int32Array,
  n: number,
  order: number,
  residualsOut: Float64Array
): number {
  let absSum = 0;
  if (order === 0) {
    for (let i = 0; i < n; i++) {
      const r = samples[i];
      residualsOut[i] = r;
      absSum += Math.abs(r);
    }
  } else if (order === 1) {
    for (let i = 1; i < n; i++) {
      const r = samples[i] - samples[i - 1];
      residualsOut[i] = r;
      absSum += Math.abs(r);
    }
  } else if (order === 2) {
    for (let i = 2; i < n; i++) {
      const r = samples[i] - 2 * samples[i - 1] + samples[i - 2];
      residualsOut[i] = r;
      absSum += Math.abs(r);
    }
  } else if (order === 3) {
    for (let i = 3; i < n; i++) {
      const r = samples[i] - 3 * samples[i - 1] + 3 * samples[i - 2] - samples[i - 3];
      residualsOut[i] = r;
      absSum += Math.abs(r);
    }
  } else {
    for (let i = 4; i < n; i++) {
      const r =
        samples[i] -
        4 * samples[i - 1] +
        6 * samples[i - 2] -
        4 * samples[i - 3] +
        samples[i - 4];
      residualsOut[i] = r;
      absSum += Math.abs(r);
    }
  }
  return absSum;
}

function encodeSubframe(
  writer: BitWriter,
  samples: Int32Array,
  n: number,
  bps: number,
  maxFixedOrder: number,
  maxPartitionOrder: number,
  scratchResid: Float64Array,
  bestResid: Float64Array
): void {
  // Check CONSTANT subframe first
  const first = samples[0];
  let allSame = true;
  for (let i = 1; i < n; i++) {
    if (samples[i] !== first) {
      allSame = false;
      break;
    }
  }
  if (allSame) {
    writer.writeBits(0b000000_0, 7); // zero bit + subframe type 0 + no wasted bits
    writer.writeBits(0, 1); // total 8 bits: 0 | 000000 | 0
    writer.writeSignedBits(first, bps);
    return;
  }

  // Test FIXED orders 0..maxFixedOrder
  let bestOrder = -1;
  let bestSum = Infinity;
  if (maxFixedOrder >= 0 && n > 4) {
    for (let ord = 0; ord <= Math.min(4, maxFixedOrder); ord++) {
      const sum = estimateSubframeFixedOrder(samples, n, ord, scratchResid);
      if (sum < bestSum) {
        bestSum = sum;
        bestOrder = ord;
        bestResid.set(scratchResid.subarray(0, n));
      }
    }
  }

  // Encode best FIXED candidate into a temporary BitWriter and compare against VERBATIM
  if (bestOrder >= 0) {
    let partOrder = maxPartitionOrder;
    while (partOrder > 0) {
      const parts = 1 << partOrder;
      if (n % parts === 0 && n / parts > bestOrder) break;
      partOrder--;
    }

    const fixedWriter = new BitWriter();
    // 1 zero bit + type (001000 | order) + 0 wasted bits = 8 bits
    fixedWriter.writeBits(0, 1);
    fixedWriter.writeBits(8 + bestOrder, 6);
    fixedWriter.writeBits(0, 1);

    // Warmup samples
    for (let i = 0; i < bestOrder; i++) {
      fixedWriter.writeSignedBits(samples[i], bps);
    }

    // Residual coding method: 00 = 4-bit Rice parameter (0..14), 01 = 5-bit Rice parameter (0..30)
    const use5BitRice = bps > 16;
    fixedWriter.writeBits(use5BitRice ? 1 : 0, 2);
    fixedWriter.writeBits(partOrder, 4);

    const numParts = 1 << partOrder;
    const partSize = n / numParts;
    const riceEscape = use5BitRice ? 31 : 15;
    const riceBits = use5BitRice ? 5 : 4;
    const maxRiceParam = riceEscape - 1;

    let abortFixed = false;
    for (let p = 0; p < numParts; p++) {
      const start = p === 0 ? bestOrder : p * partSize;
      const end = (p + 1) * partSize;
      const count = end - start;
      let sumAbs = 0;
      let maxAbs = 0;
      for (let i = start; i < end; i++) {
        const a = Math.abs(bestResid[i]);
        sumAbs += a;
        if (a > maxAbs) maxAbs = a;
      }
      const mean = sumAbs / Math.max(1, count);
      let k = mean > 0.5 ? Math.floor(Math.log2(mean * 1.4427)) : 0;
      k = Math.max(0, Math.min(maxRiceParam, k));

      // Guard against huge unary quotients
      if (Math.floor(zigzagEncode(maxAbs) / Math.pow(2, k)) > 4096) {
        // Increase k if feasible
        while (k < maxRiceParam && Math.floor(zigzagEncode(maxAbs) / Math.pow(2, k)) > 4096) {
          k++;
        }
        if (Math.floor(zigzagEncode(maxAbs) / Math.pow(2, k)) > 4096) {
          abortFixed = true;
          break;
        }
      }

      fixedWriter.writeBits(k, riceBits);
      const mask = (1 << k) - 1;
      for (let i = start; i < end; i++) {
        const u = zigzagEncode(bestResid[i]);
        const q = Math.floor(u / Math.pow(2, k));
        fixedWriter.writeUnaryZeros(q);
        if (k > 0) {
          fixedWriter.writeBits(u & mask, k);
        }
      }
    }

    const verbatimBits = 8 + n * bps;
    const fixedApproxBits = fixedWriter.lengthBytes * 8;
    if (!abortFixed && fixedApproxBits < verbatimBits) {
      // Replay fixed cleanly without premature padding by writing directly into `writer`
      writer.writeBits(0, 1);
      writer.writeBits(8 + bestOrder, 6);
      writer.writeBits(0, 1);
      for (let i = 0; i < bestOrder; i++) {
        writer.writeSignedBits(samples[i], bps);
      }
      writer.writeBits(use5BitRice ? 1 : 0, 2);
      writer.writeBits(partOrder, 4);
      for (let p = 0; p < numParts; p++) {
        const start = p === 0 ? bestOrder : p * partSize;
        const end = (p + 1) * partSize;
        const count = end - start;
        let sumAbs = 0;
        let maxAbs = 0;
        for (let i = start; i < end; i++) {
          const a = Math.abs(bestResid[i]);
          sumAbs += a;
          if (a > maxAbs) maxAbs = a;
        }
        const mean = sumAbs / Math.max(1, count);
        let k = mean > 0.5 ? Math.floor(Math.log2(mean * 1.4427)) : 0;
        k = Math.max(0, Math.min(maxRiceParam, k));
        while (k < maxRiceParam && Math.floor(zigzagEncode(maxAbs) / Math.pow(2, k)) > 4096) {
          k++;
        }
        writer.writeBits(k, riceBits);
        const mask = (1 << k) - 1;
        for (let i = start; i < end; i++) {
          const u = zigzagEncode(bestResid[i]);
          const q = Math.floor(u / Math.pow(2, k));
          writer.writeUnaryZeros(q);
          if (k > 0) {
            writer.writeBits(u & mask, k);
          }
        }
      }
      return;
    }
  }

  // Fallback VERBATIM subframe
  writer.writeBits(0, 1);
  writer.writeBits(1, 6);
  writer.writeBits(0, 1);
  for (let i = 0; i < n; i++) {
    writer.writeSignedBits(samples[i], bps);
  }
}

function getSampleRateHeaderCode(sampleRate: number): { code: number; extraBits: 0 | 16; extraVal: number } {
  const sr = Math.round(sampleRate);
  if (sr === 44100) return { code: 0b1001, extraBits: 0, extraVal: 0 };
  if (sr === 48000) return { code: 0b1010, extraBits: 0, extraVal: 0 };
  if (sr === 88200) return { code: 0b1000, extraBits: 0, extraVal: 0 };
  if (sr === 96000) return { code: 0b1011, extraBits: 0, extraVal: 0 };
  if (sr % 10 === 0 && sr / 10 <= 65535) {
    return { code: 0b1110, extraBits: 16, extraVal: sr / 10 };
  }
  return { code: 0b1101, extraBits: 16, extraVal: sr };
}

function getBlockSizeHeaderCode(blockSize: number): { code: number; extraBits: 0 | 16; extraVal: number } {
  if (blockSize === 192) return { code: 0b0001, extraBits: 0, extraVal: 0 };
  if (blockSize === 576) return { code: 0b0010, extraBits: 0, extraVal: 0 };
  if (blockSize === 1152) return { code: 0b0011, extraBits: 0, extraVal: 0 };
  if (blockSize === 2304) return { code: 0b0100, extraBits: 0, extraVal: 0 };
  if (blockSize === 4608) return { code: 0b0101, extraBits: 0, extraVal: 0 };
  if (blockSize === 256) return { code: 0b1000, extraBits: 0, extraVal: 0 };
  if (blockSize === 512) return { code: 0b1001, extraBits: 0, extraVal: 0 };
  if (blockSize === 1024) return { code: 0b1010, extraBits: 0, extraVal: 0 };
  if (blockSize === 2048) return { code: 0b1011, extraBits: 0, extraVal: 0 };
  if (blockSize === 4096) return { code: 0b1100, extraBits: 0, extraVal: 0 };
  if (blockSize === 8192) return { code: 0b1101, extraBits: 0, extraVal: 0 };
  if (blockSize === 16384) return { code: 0b1110, extraBits: 0, extraVal: 0 };
  if (blockSize === 32768) return { code: 0b1111, extraBits: 0, extraVal: 0 };
  return { code: 0b0111, extraBits: 16, extraVal: blockSize - 1 };
}

/**
 * Encodes stereo (or mono) Float32Array audio into a genuine lossless FLAC file
 * with STREAMINFO (including raw PCM MD5 signature), VORBIS_COMMENT metadata,
 * fixed-predictor Rice-compressed frames, and CRC-8/CRC-16 frame checksums.
 */
export function encodeFlac(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: EncodeFlacOptions = {}
): Uint8Array {
  const bitDepth: SupportedFlacBitDepth = options.bitDepth ?? 24;
  const compressionLevel = Math.max(0, Math.min(8, Math.round(options.compressionLevel ?? 5)));
  const applyDither = options.dither ?? true;

  const numChannels = Math.max(1, Math.min(2, channels.length));
  const leftF = channels[0] ?? new Float32Array(0);
  const rightF = numChannels > 1 ? (channels[1] ?? leftF) : leftF;
  const totalSamples = leftF.length;
  const cleanRate = Math.round(sampleRate);

  const blockSize = compressionLevel <= 1 ? 1152 : 4096;
  const maxFixedOrder = compressionLevel === 0 ? 1 : compressionLevel <= 3 ? 2 : 4;
  const maxPartOrder = compressionLevel === 0 ? 0 : compressionLevel <= 3 ? 2 : 4;
  const tryMidSide = numChannels === 2 && compressionLevel >= 2;

  // Quantize Float32 -> signed integer array + feed MD5
  const leftI = new Int32Array(totalSamples);
  const rightI = numChannels > 1 ? new Int32Array(totalSamples) : leftI;
  const md5 = new Md5Hasher();
  const ditherL = applyDither ? createDitherPrng(0x5f3759df) : null;
  const ditherR = applyDither ? createDitherPrng(0x9e3779b9) : null;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const md5Chunk = new Uint8Array(Math.min(16384, Math.max(1, totalSamples)) * numChannels * bytesPerSample);
  let md5Off = 0;

  const scalePos = bitDepth === 24 ? 0x7fffff : 0x7fff;
  const scaleNeg = bitDepth === 24 ? 0x800000 : 0x8000;
  const maxInt = bitDepth === 24 ? 0x7fffff : 0x7fff;
  const minInt = bitDepth === 24 ? -0x800000 : -0x8000;

  for (let i = 0; i < totalSamples; i++) {
    const l = Math.max(-1, Math.min(1, leftF[i]));
    const li = Math.max(minInt, Math.min(maxInt, Math.round((l < 0 ? l * scaleNeg : l * scalePos) + (ditherL ? ditherL() : 0))));
    leftI[i] = li;

    if (bitDepth === 24) {
      md5Chunk[md5Off++] = li & 0xff;
      md5Chunk[md5Off++] = (li >> 8) & 0xff;
      md5Chunk[md5Off++] = (li >> 16) & 0xff;
    } else {
      md5Chunk[md5Off++] = li & 0xff;
      md5Chunk[md5Off++] = (li >> 8) & 0xff;
    }

    if (numChannels > 1) {
      const r = Math.max(-1, Math.min(1, rightF[i]));
      const ri = Math.max(minInt, Math.min(maxInt, Math.round((r < 0 ? r * scaleNeg : r * scalePos) + (ditherR ? ditherR() : 0))));
      rightI[i] = ri;
      if (bitDepth === 24) {
        md5Chunk[md5Off++] = ri & 0xff;
        md5Chunk[md5Off++] = (ri >> 8) & 0xff;
        md5Chunk[md5Off++] = (ri >> 16) & 0xff;
      } else {
        md5Chunk[md5Off++] = ri & 0xff;
        md5Chunk[md5Off++] = (ri >> 8) & 0xff;
      }
    }

    if (md5Off + numChannels * bytesPerSample > md5Chunk.length) {
      md5.update(md5Chunk, md5Off);
      md5Off = 0;
    }
  }
  if (md5Off > 0) {
    md5.update(md5Chunk, md5Off);
  }
  const md5Digest = md5.digest();

  // Build metadata blocks
  const vorbisPayload = buildVorbisCommentPayload(options.metadata);
  const vorbisBlock = new Uint8Array(4 + vorbisPayload.length);
  vorbisBlock[0] = 0x80 | 4; // isLast = 1, type = VORBIS_COMMENT (4)
  vorbisBlock[1] = (vorbisPayload.length >> 16) & 0xff;
  vorbisBlock[2] = (vorbisPayload.length >> 8) & 0xff;
  vorbisBlock[3] = vorbisPayload.length & 0xff;
  vorbisBlock.set(vorbisPayload, 4);

  // Encode frames
  const srCode = getSampleRateHeaderCode(cleanRate);
  const bpsCode = bitDepth === 24 ? 0b110 : 0b100;
  const frameChunks: Uint8Array[] = [];
  let minFrameSize = Infinity;
  let maxFrameSize = 0;

  const chA = new Int32Array(blockSize);
  const chB = new Int32Array(blockSize);
  const midArr = new Int32Array(blockSize);
  const sideArr = new Int32Array(blockSize);
  const scratchResid = new Float64Array(blockSize);
  const bestResid = new Float64Array(blockSize);

  let sampleOffset = 0;
  let frameIndex = 0;
  while (sampleOffset < totalSamples) {
    const n = Math.min(blockSize, totalSamples - sampleOffset);
    chA.set(leftI.subarray(sampleOffset, sampleOffset + n), 0);
    if (numChannels > 1) {
      chB.set(rightI.subarray(sampleOffset, sampleOffset + n), 0);
    }

    // Check Mid/Side benefit
    let channelAssign = numChannels === 2 ? 0b0001 : 0b0000;
    let useMidSide = false;
    if (tryMidSide && n > 16) {
      let lrEnergy = 0;
      let msEnergy = 0;
      for (let i = 0; i < n; i++) {
        const l = chA[i];
        const r = chB[i];
        const s = l - r;
        const m = Math.floor((l + r) / 2);
        midArr[i] = m;
        sideArr[i] = s;
        lrEnergy += Math.abs(l) + Math.abs(r);
        msEnergy += Math.abs(m) + Math.abs(s);
      }
      if (msEnergy < lrEnergy * 0.94) {
        useMidSide = true;
        channelAssign = 0b1010; // Mid/Side
      }
    }

    const fw = new BitWriter();
    const bsCode = getBlockSizeHeaderCode(n);

    // Frame header
    fw.writeBits(0b11111111111110, 14); // Sync
    fw.writeBits(0, 1); // Reserved
    fw.writeBits(0, 1); // Fixed-blocksize strategy
    fw.writeBits(bsCode.code, 4);
    fw.writeBits(srCode.code, 4);
    fw.writeBits(channelAssign, 4);
    fw.writeBits(bpsCode, 3);
    fw.writeBits(0, 1); // Reserved
    fw.writeUtf8Uint(frameIndex);
    if (bsCode.extraBits === 16) fw.writeBits(bsCode.extraVal, 16);
    if (srCode.extraBits === 16) fw.writeBits(srCode.extraVal, 16);
    fw.alignToByte();
    const crc8 = computeCrc8(fw.bufferRef, 0, fw.lengthBytes);
    fw.writeByte(crc8);

    // Subframes
    if (numChannels === 1) {
      encodeSubframe(fw, chA, n, bitDepth, maxFixedOrder, maxPartOrder, scratchResid, bestResid);
    } else if (useMidSide) {
      encodeSubframe(fw, midArr, n, bitDepth, maxFixedOrder, maxPartOrder, scratchResid, bestResid);
      encodeSubframe(
        fw,
        sideArr,
        n,
        bitDepth + 1,
        maxFixedOrder,
        maxPartOrder,
        scratchResid,
        bestResid
      );
    } else {
      encodeSubframe(fw, chA, n, bitDepth, maxFixedOrder, maxPartOrder, scratchResid, bestResid);
      encodeSubframe(fw, chB, n, bitDepth, maxFixedOrder, maxPartOrder, scratchResid, bestResid);
    }

    fw.alignToByte();
    const crc16 = computeCrc16(fw.bufferRef, 0, fw.lengthBytes);
    fw.writeByte((crc16 >> 8) & 0xff);
    fw.writeByte(crc16 & 0xff);

    const frameBytes = fw.toUint8Array();
    frameChunks.push(frameBytes);
    if (frameBytes.length < minFrameSize) minFrameSize = frameBytes.length;
    if (frameBytes.length > maxFrameSize) maxFrameSize = frameBytes.length;

    sampleOffset += n;
    frameIndex++;
  }

  if (frameChunks.length === 0) {
    minFrameSize = 0;
    maxFrameSize = 0;
  }

  // Build STREAMINFO (4 header + 34 payload)
  const streamInfo = new Uint8Array(38);
  streamInfo[0] = 0; // Not last, type = STREAMINFO (0)
  streamInfo[1] = 0;
  streamInfo[2] = 0;
  streamInfo[3] = 34;

  const siWriter = new BitWriter();
  siWriter.writeBits(blockSize, 16);
  siWriter.writeBits(blockSize, 16);
  siWriter.writeBits(minFrameSize, 24);
  siWriter.writeBits(maxFrameSize, 24);
  siWriter.writeBits(cleanRate, 20);
  siWriter.writeBits(numChannels - 1, 3);
  siWriter.writeBits(bitDepth - 1, 5);
  siWriter.writeBits(totalSamples, 36);
  siWriter.writeBytes(md5Digest);
  streamInfo.set(siWriter.toUint8Array().subarray(0, 34), 4);

  const totalOutSize =
    4 +
    streamInfo.length +
    vorbisBlock.length +
    frameChunks.reduce((acc, c) => acc + c.length, 0);
  const result = new Uint8Array(totalOutSize);
  let outOff = 0;
  result[outOff++] = 'f'.charCodeAt(0);
  result[outOff++] = 'L'.charCodeAt(0);
  result[outOff++] = 'a'.charCodeAt(0);
  result[outOff++] = 'C'.charCodeAt(0);
  result.set(streamInfo, outOff);
  outOff += streamInfo.length;
  result.set(vorbisBlock, outOff);
  outOff += vorbisBlock.length;
  for (const fc of frameChunks) {
    result.set(fc, outOff);
    outOff += fc.length;
  }
  return result;
}
