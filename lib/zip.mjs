import zlib from 'node:zlib';
import { httpError } from './utils.mjs';

/* Minimal ZIP reader/writer (store + deflate) with zip-bomb guards.
 * No external dependencies. Used for OOXML (docx/xlsx/pptx). */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** entries: [{name, data: Buffer|string}] -> Buffer (deflate when it helps) */
export function createZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const stored = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, stored);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(stored.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);

    offset += local.length + name.length + stored.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

export const ZIP_LIMITS = {
  maxEntries: 300,
  maxEntryBytes: 12 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxRatio: 120,
};

/** Parse a ZIP buffer into Map<name, Buffer>, enforcing bomb guards. */
export function parseZip(buffer, limits = ZIP_LIMITS) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw httpError(400, 'الملف ليس ZIP/Office صالحًا');
  }
  // Find End Of Central Directory (scan last 64KB).
  let eocd = -1;
  const scanStart = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= scanStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw httpError(400, 'الملف ليس ZIP/Office صالحًا (لا يوجد فهرس ZIP)');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (count > limits.maxEntries) {
    throw httpError(413, `الملف يحتوي ملفات داخلية كثيرة جدًا (${count}، الحد ${limits.maxEntries})`);
  }

  const files = new Map();
  let pos = centralOffset;
  let totalUncompressed = 0;
  for (let n = 0; n < count; n++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw httpError(400, 'بنية ZIP تالفة');
    }
    const method = buffer.readUInt16LE(pos + 10);
    const crc = buffer.readUInt32LE(pos + 16);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith('/')) continue;
    if (name.startsWith('/') || name.split('/').includes('..') || name.includes('\\')) {
      throw httpError(400, `مسار داخلي غير آمن في الملف: ${name}`);
    }
    if (uncompressedSize > limits.maxEntryBytes) {
      throw httpError(413, `ملف داخلي أكبر من الحد المسموح: ${name}`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > limits.maxTotalBytes) {
      throw httpError(413, 'الحجم الكلي بعد فك الضغط أكبر من الحد المسموح (حماية من zip bomb)');
    }
    if (compressedSize > 0 && uncompressedSize > 1024 * 1024
        && uncompressedSize / compressedSize > limits.maxRatio) {
      throw httpError(413, 'نسبة ضغط مريبة داخل الملف (حماية من zip bomb)');
    }
    if (files.has(name)) continue; // keep first, ignore duplicates

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw httpError(400, 'بنية ZIP تالفة عند ملف داخلي');
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw httpError(400, 'بنية ZIP تالفة (بيانات مقتطعة)');
    const raw = buffer.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: limits.maxEntryBytes });
      } catch {
        throw httpError(400, `تعذر فك ضغط ملف داخلي: ${name}`);
      }
    } else {
      throw httpError(415, `طريقة ضغط ZIP غير مدعومة (${method}) في: ${name}`);
    }
    if (data.length !== uncompressedSize) throw httpError(400, `حجم ملف داخلي لا يطابق الفهرس: ${name}`);
    if (crc32(data) !== crc) throw httpError(400, `فشل فحص سلامة ملف داخلي (CRC): ${name}`);
    files.set(name, data);
  }
  return files;
}
