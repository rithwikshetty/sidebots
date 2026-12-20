import { crc32, inflateRawSync } from "node:zlib";

type ZipEntry = { name: string; flags: number; checksum: number; method: number; compressedSize: number; uncompressedSize: number; localHeaderOffset: number };

/** Lists entries from a ZIP central directory without decompressing any payload. */
export function listZipEntries(zip: Uint8Array, maxEntries = 65535): ZipEntry[] {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0 || buf.readUInt32LE(eocd + 4) !== 0 || eocd + 22 + buf.readUInt16LE(eocd + 20) !== buf.length) return [];
  const totalEntries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  if (totalEntries > maxEntries || totalEntries !== buf.readUInt16LE(eocd + 8) || offset + buf.readUInt32LE(eocd + 12) !== eocd) return [];
  const entries: ZipEntry[] = [];
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > eocd || buf.readUInt32LE(offset) !== 0x02014b50) return [];
    const flags = buf.readUInt16LE(offset + 8);
    const checksum = buf.readUInt32LE(offset + 16);
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    if (nameLen > 1024 || offset + 46 + nameLen + extraLen + commentLen > eocd) return [];
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith("/")) entries.push({ name, flags, checksum, method, compressedSize, uncompressedSize, localHeaderOffset });
  }
  return offset === eocd ? entries : [];
}

/** Decompresses a single ZIP entry with a strict maximum expanded-size budget. */
export function zipBytes(zip: Uint8Array, entry: ZipEntry, maxBytes: number): Buffer | null {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  if (entry.localHeaderOffset + 30 > buf.length || buf.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) return null;
  if (entry.uncompressedSize > maxBytes || buf.readUInt16LE(entry.localHeaderOffset + 8) !== entry.method) return null;
  if ((entry.flags | buf.readUInt16LE(entry.localHeaderOffset + 6)) & 1) return null;
  const localNameLen = buf.readUInt16LE(entry.localHeaderOffset + 26);
  const localExtraLen = buf.readUInt16LE(entry.localHeaderOffset + 28);
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  if (dataStart + entry.compressedSize > buf.length) return null;
  const nameStart = entry.localHeaderOffset + 30;
  if (buf.toString("utf8", nameStart, nameStart + localNameLen) !== entry.name) return null;
  const slice = buf.subarray(dataStart, dataStart + entry.compressedSize);
  try {
    const raw = entry.method === 0 ? slice : entry.method === 8 ? inflateRawSync(slice, { maxOutputLength: maxBytes }) : null;
    if (!raw || raw.length !== entry.uncompressedSize || raw.length > maxBytes || crc32(raw) !== entry.checksum) return null;
    return raw;
  } catch {
    return null;
  }
}

export function extractZipEntry(zip: Uint8Array, entry: ZipEntry, maxBytes: number): string | null {
  const raw = zipBytes(zip, entry, maxBytes);
  if (!raw) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    return null;
  }
}

export function whatsAppTranscript(zip: Uint8Array): string | null {
  const entries = listZipEntries(zip, 4096).filter(({ name }) => {
    const parts = name.split("/");
    if (name.includes("\\") || parts.some((part) => !part || part.startsWith(".") || part === "__MACOSX")) return false;
    return /^(?:_chat|WhatsApp Chat.*)\.txt$/i.test(parts.at(-1)!);
  });
  if (entries.length !== 1) return null;
  const text = extractZipEntry(zip, entries[0], 10 * 1024 * 1024);
  return text?.trim() && !text.includes("\0") ? text : null;
}
