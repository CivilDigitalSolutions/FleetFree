// Just enough ZIP to read and write .xlsx files, using only what the browser
// provides: Uint8Array, DataView and CompressionStream('deflate-raw').
//
// A spreadsheet someone imports may have come from anywhere, so the reader
// assumes the worst. It refuses encryption, ZIP64, multi-disk archives and every
// compression method but stored and deflate. It limits the number of entries
// and their total size before inflating, then stops the inflater one byte past
// the declared size, so a zip bomb runs out of room after a few megabytes
// rather than after the browser tab's memory.

export class ZipError extends Error {}

const LIMITS = {
  maxEntries: 2000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
};

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder('utf-8');

// ── CRC-32 ─────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ── Compression ────────────────────────────────────────────────────────────

async function collect(readable, limit = Infinity) {
  const reader = readable.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new ZipError('The file is damaged');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

function through(bytes, stream) {
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  return stream.readable;
}

export const deflateRaw = (bytes) => collect(through(bytes, new CompressionStream('deflate-raw')));

async function inflateRaw(bytes, limit) {
  try {
    return await collect(through(bytes, new DecompressionStream('deflate-raw')), limit);
  } catch {
    throw new ZipError('The file is damaged');
  }
}

// ── Reading ────────────────────────────────────────────────────────────────

const asBytes = (data) => {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
};

function findEndOfCentralDirectory(view) {
  // The record is 22 bytes plus a comment of at most 65535.
  const stop = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let i = view.byteLength - 22; i >= stop; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) return i;
  }
  throw new ZipError('This is not a spreadsheet file that can be read');
}

/**
 * Open a ZIP archive held in memory.
 * @returns {{ names: string[], has(name): boolean, read(name): Promise<Uint8Array> }}
 */
export function readZip(data, limits = {}) {
  const { maxEntries, maxEntryBytes, maxTotalBytes } = { ...LIMITS, ...limits };
  const buf = asBytes(data);
  if (!buf || buf.length < 22) throw new ZipError('The file is empty or not a spreadsheet');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (p) => view.getUint16(p, true);
  const u32 = (p) => view.getUint32(p, true);

  const eocd = findEndOfCentralDirectory(view);
  if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0) throw new ZipError('Spanned archives are not supported');
  const count = u16(eocd + 10);
  const size = u32(eocd + 12);
  const offset = u32(eocd + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new ZipError('This file is too large to import');
  }
  if (count > maxEntries) throw new ZipError('This file has too many parts to be a spreadsheet');
  if (offset + size > eocd) throw new ZipError('The file is damaged');

  const entries = new Map();
  let total = 0;
  let p = offset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > eocd || u32(p) !== CENTRAL_SIG) throw new ZipError('The file is damaged');
    const flags = u16(p + 8);
    const method = u16(p + 10);
    const crc = u32(p + 16);
    const compressed = u32(p + 20);
    const uncompressed = u32(p + 24);
    const nameLen = u16(p + 28);
    const extraLen = u16(p + 30);
    const commentLen = u16(p + 32);
    const local = u32(p + 42);
    if (p + 46 + nameLen > eocd) throw new ZipError('The file is damaged');
    const name = fromUtf8.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    if (flags & 0x1) throw new ZipError('Password-protected spreadsheets cannot be imported');
    if (method !== 0 && method !== 8) throw new ZipError('The file uses a compression method that is not supported');
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || local === 0xffffffff) {
      throw new ZipError('This file is too large to import');
    }
    if (uncompressed > maxEntryBytes) throw new ZipError('Part of this file is too large to import');
    total += uncompressed;
    if (total > maxTotalBytes) throw new ZipError('This file is too large to import');
    if (entries.has(name)) throw new ZipError('The file is damaged');
    if (name.endsWith('/')) continue;
    entries.set(name, { method, crc, compressed, uncompressed, local });
  }

  const read = async (name) => {
    const e = entries.get(name);
    if (!e) throw new ZipError(`The file has no ${name}`);
    if (e.local + 30 > buf.length || u32(e.local) !== LOCAL_SIG) throw new ZipError('The file is damaged');
    const start = e.local + 30 + u16(e.local + 26) + u16(e.local + 28);
    if (start + e.compressed > buf.length) throw new ZipError('The file is damaged');
    const raw = buf.subarray(start, start + e.compressed);
    // One byte more than declared, so a lie about the size shows up as a
    // mismatch instead of a silent truncation.
    const out = e.method === 0 ? raw : await inflateRaw(raw, e.uncompressed + 1);
    if (out.length !== e.uncompressed || crc32(out) !== e.crc) throw new ZipError('The file is damaged');
    return out;
  };

  return { names: [...entries.keys()], has: (name) => entries.has(name), read };
}

/** Read one entry as UTF-8 text, without a byte-order mark. */
export async function readText(zip, name) {
  return fromUtf8.decode(await zip.read(name)).replace(/^﻿/, '');
}

// ── Writing ────────────────────────────────────────────────────────────────

/**
 * Build a ZIP archive.
 * @param {{name: string, data: Uint8Array|string}[]} files
 * @returns {Promise<Uint8Array>}
 */
export async function writeZip(files) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  // A fixed timestamp (1 Jan 2020): the content says when it was made, and the
  // same data then gives the same bytes.
  const time = 0;
  const date = ((2020 - 1980) << 9) | (1 << 5) | 1;
  for (const f of files) {
    const name = utf8.encode(f.name);
    const data = typeof f.data === 'string' ? utf8.encode(f.data) : asBytes(f.data);
    const deflated = await deflateRaw(data);
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, LOCAL_SIG, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // names are UTF-8
    local.setUint16(8, 8, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, deflated.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, deflated);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, CENTRAL_SIG, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, 8, true);
    central.setUint16(12, time, true);
    central.setUint16(14, date, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, deflated.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    centrals.push(new Uint8Array(central.buffer), name);

    offset += 30 + name.length + deflated.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, EOCD_SIG, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const all = [...parts, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let p = 0;
  for (const b of all) {
    out.set(b, p);
    p += b.length;
  }
  return out;
}
