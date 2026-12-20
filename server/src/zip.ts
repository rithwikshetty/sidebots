import { inflateRawSync } from "node:zlib";

export type ZipEntry = { name: string; crc: number; method: number; compressedSize: number; uncompressedSize: number; localHeaderOffset: number };

/** Lists entries from a ZIP central directory without decompressing any payload. */
export function listZipEntries(zip: Uint8Array): ZipEntry[] {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const totalEntries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < totalEntries && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const crc = buf.readUInt32LE(offset + 16);
    if (buf.readUInt16LE(offset + 8) & 1) return [];
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;
    entries.push({ name, crc, method, compressedSize, uncompressedSize, localHeaderOffset });
  }
  return entries.length === totalEntries && offset === eocd ? entries : [];
}

/** Decompresses a single ZIP entry with a strict maximum expanded-size budget. */
export function zipBytes(zip: Uint8Array, entry: ZipEntry, maxBytes: number): Buffer | null {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  if (entry.localHeaderOffset + 30 > buf.length || buf.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) return null;
  const localNameLen = buf.readUInt16LE(entry.localHeaderOffset + 26);
  const localExtraLen = buf.readUInt16LE(entry.localHeaderOffset + 28);
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  if (dataStart + entry.compressedSize > buf.length) return null;
  const slice = buf.subarray(dataStart, dataStart + entry.compressedSize);
  try {
    if (entry.method === 0) {
      if (slice.length > maxBytes) return null;
      return slice;
    }
    if (entry.method === 8) {
      const inflated = inflateRawSync(slice, { maxOutputLength: maxBytes });
      return inflated;
    }
    return null;
  } catch {
    return null;
  }
}

export function extractZipEntry(zip: Uint8Array, entry: ZipEntry, maxBytes: number): string | null {
  return zipBytes(zip, entry, maxBytes)?.toString("utf8") ?? null;
}
