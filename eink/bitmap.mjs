// eink/bitmap.mjs — pure-Node PNG decoder, 400x300 1-bit MSB-first bitmap packer (15,000 B), ETag hash, and 1-bit PNG preview encoder.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_DIM = 2048;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Decodes standard non-interlaced 8-bit PNG (grayscale, RGB, RGBA) produced by Chromium/Playwright.
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idatParts = [];
  let offset = 8;

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) throw new Error(`Truncated PNG chunk: ${type}`);

    if (type === 'IHDR') {
      if (len !== 13) throw new Error('Malformed IHDR');
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === 'IDAT') {
      idatParts.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || width > MAX_DIM || height > MAX_DIM) {
    throw new Error(`Unsupported PNG dimensions: ${width}x${height}`);
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} interlace=${interlace}`);
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (!channels) throw new Error(`Unsupported PNG colorType=${colorType}`);

  const stride = width * channels;
  const expectedRaw = (stride + 1) * height;
  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  if (inflated.length < expectedRaw) {
    throw new Error(`Corrupt PNG IDAT length: got ${inflated.length}, expected ${expectedRaw}`);
  }

  const pixels = Buffer.allocUnsafe(width * height * channels);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[src++];
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const raw = inflated[src++];
      const a = x >= channels ? pixels[rowOff + x - channels] : 0;
      const b = y > 0 ? pixels[prevOff + x] : 0;
      const c = (x >= channels && y > 0) ? pixels[prevOff + x - channels] : 0;
      let val;
      if (filter === 0) val = raw;
      else if (filter === 1) val = (raw + a) & 0xff;
      else if (filter === 2) val = (raw + b) & 0xff;
      else if (filter === 3) val = (raw + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter} at row ${y}`);
      pixels[rowOff + x] = val;
    }
  }

  return { width, height, channels, pixels };
}

// Packs decoded pixels into a row-major MSB-first 1-bit monochrome buffer.
// Default polarity (invertBits=false): 1 = WHITE, 0 = BLACK (matches GxEPD2 drawImage / standard e-paper SRAM).
// Set invertBits=true for 1 = BLACK, 0 = WHITE (matches Adafruit_GFX drawBitmap foreground=BLACK).
export function packMonochrome1Bit(decoded, { expectedWidth = 400, expectedHeight = 300, threshold = 160, invertBits = false } = {}) {
  const { width, height, channels, pixels } = decoded;
  if (width !== expectedWidth || height !== expectedHeight) {
    throw new Error(`Bitmap dimension mismatch: got ${width}x${height}, expected ${expectedWidth}x${expectedHeight}`);
  }
  if (width % 8 !== 0) throw new Error(`Width must be multiple of 8: ${width}`);

  const rowBytes = width / 8;
  const out = Buffer.alloc(rowBytes * height, 0);
  let blackPixels = 0;

  for (let y = 0; y < height; y++) {
    const outRow = y * rowBytes;
    const inRow = y * width * channels;
    for (let x = 0; x < width; x++) {
      const idx = inRow + x * channels;
      let lum;
      if (channels === 1) {
        lum = pixels[idx];
      } else {
        const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
        const a = channels === 4 ? pixels[idx + 3] : 255;
        const rawLum = (r * 77 + g * 150 + b * 29) >> 8;
        lum = a === 255 ? rawLum : ((rawLum * a + 255 * (255 - a)) / 255) | 0;
      }
      const isWhite = lum >= threshold;
      if (!isWhite) blackPixels++;
      const bit = invertBits ? (isWhite ? 0 : 1) : (isWhite ? 1 : 0);
      if (bit) out[outRow + (x >> 3)] |= (0x80 >> (x & 7));
    }
  }

  return {
    buffer: out,
    width,
    height,
    bytes: out.length,
    blackRatio: Number((blackPixels / (width * height)).toFixed(4))
  };
}

// Encodes a packed 1-bit buffer back into an exact 1-bit grayscale PNG for crisp browser/local previewing.
export function encodeMonoPng(packed, width, height, { invertBits = false } = {}) {
  const rowBytes = width / 8;
  if (packed.length !== rowBytes * height) {
    throw new Error(`Packed buffer size mismatch: got ${packed.length}, expected ${rowBytes * height}`);
  }
  const raw = Buffer.allocUnsafe((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (rowBytes + 1);
    raw[dst] = 0; // filter None
    const src = y * rowBytes;
    if (invertBits) {
      for (let i = 0; i < rowBytes; i++) raw[dst + 1 + i] = packed[src + i] ^ 0xff;
    } else {
      packed.copy(raw, dst + 1, src, src + rowBytes);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 1; // 1-bit depth
  ihdr[9] = 0; // grayscale (0=black, 1=white)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

export function computeEtag(buffer) {
  return `"${crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16)}"`;
}

export function pngToEinkFrame(pngBuffer, opts = {}) {
  const decoded = decodePng(pngBuffer);
  const packed = packMonochrome1Bit(decoded, opts);
  const previewPng = encodeMonoPng(packed.buffer, packed.width, packed.height, { invertBits: opts.invertBits });
  return {
    bin: packed.buffer,
    png: previewPng,
    etag: computeEtag(packed.buffer),
    bytes: packed.bytes,
    blackRatio: packed.blackRatio
  };
}
