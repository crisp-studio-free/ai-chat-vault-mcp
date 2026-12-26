import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

const DEFAULT_LIMITS: ZipLimits = {
  maxEntries: 20_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
};

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/**
 * Minimal in-memory ZIP reader (stored + deflate entries, no ZIP64, no encryption).
 * It exists so the MCP server can index the extension's Obsidian / Google Drive backup
 * ZIP exports without adding a runtime dependency.
 */
export function readZip(buffer: Buffer, limits: Partial<ZipLimits> = {}): ZipEntry[] {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (buffer.length < 22) throw new Error('Not a ZIP archive (too small).');

  let eocd = -1;
  const lowest = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= lowest; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive (end of central directory not found).');

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  if (centralOffset === 0xffffffff || totalEntries === 0xffff) throw new Error('ZIP64 archives are not supported.');
  if (totalEntries > lim.maxEntries) throw new Error(`ZIP archive has too many entries (${totalEntries}).`);
  if (centralOffset + centralSize > buffer.length) throw new Error('ZIP central directory is out of range.');

  const entries: ZipEntry[] = [];
  let totalBytes = 0;
  let p = centralOffset;
  for (let n = 0; n < totalEntries; n += 1) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== CENTRAL_SIGNATURE) {
      throw new Error('ZIP central directory entry is malformed.');
    }
    const method = buffer.readUInt16LE(p + 10);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const uncompressedSize = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // directory entry
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error(`ZIP local header for "${name}" is malformed.`);
    }
    if (uncompressedSize > lim.maxEntryBytes) throw new Error(`ZIP entry "${name}" is too large.`);
    if (totalBytes + uncompressedSize > lim.maxTotalBytes) throw new Error('ZIP archive expands to too much data.');

    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error(`ZIP entry "${name}" data is out of range.`);
    const compressed = buffer.subarray(dataStart, dataEnd);

    let data: Buffer;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) data = inflateRawSync(compressed, { maxOutputLength: lim.maxEntryBytes });
    else throw new Error(`ZIP entry "${name}" uses unsupported compression method ${method}.`);

    totalBytes += data.length;
    entries.push({ name, data });
  }
  return entries;
}
