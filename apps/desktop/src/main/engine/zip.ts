import { crc32, inflateRawSync } from "node:zlib";

/**
 * Zip-based files (.xlsx, .docx) come from outside, and a small one can unpack to gigabytes. The reading libraries
 * keep unpacking even when a part is bigger than the file says, so the parts they need are unpacked here under a real
 * limit and handed to them as a new, uncompressed zip.
 */
export type ZipLimits = {
  /** What the wanted parts may add up to once unpacked. */
  maxBytes: number;
  maxParts: number;
  wanted: (name: string) => boolean;
  tooBig: () => Error;
  unreadable: () => Error;
  /** Looks at a part before it is handed on; may throw. */
  check?: (name: string, data: Buffer) => void;
};

type Part = { name: Buffer; data: Buffer };

export function boundedZip(file: Buffer, limits: ZipLimits): Buffer {
  const { maxBytes, maxParts, wanted, tooBig, unreadable, check } = limits;
  // The directory at the end of a zip: its record is within the last 64 KB.
  let end = file.length - 22;
  while (end >= 0 && end >= file.length - 22 - 0xffff && file.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || file.readUInt32LE(end) !== 0x06054b50) throw unreadable();
  const count = file.readUInt16LE(end + 10);
  if (count > maxParts) throw tooBig();

  const entries: { name: Buffer; method: number; packed: number; declared: number; offset: number }[] = [];
  let at = file.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (file.readUInt32LE(at) !== 0x02014b50) throw unreadable();
    const nameLength = file.readUInt16LE(at + 28);
    const name = file.subarray(at + 46, at + 46 + nameLength);
    // Only the parts the reader needs.
    if (wanted(name.toString("utf8"))) {
      entries.push({
        name,
        method: file.readUInt16LE(at + 10),
        packed: file.readUInt32LE(at + 20),
        declared: file.readUInt32LE(at + 24),
        offset: file.readUInt32LE(at + 42),
      });
    }
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  if (entries.reduce((sum, e) => sum + e.declared, 0) > maxBytes) throw tooBig();

  let left = maxBytes;
  const parts = entries.map((e): Part => {
    if (file.readUInt32LE(e.offset) !== 0x04034b50) throw unreadable();
    const start = e.offset + 30 + file.readUInt16LE(e.offset + 26) + file.readUInt16LE(e.offset + 28);
    const packed = file.subarray(start, start + e.packed);
    let data: Buffer;
    if (e.method === 0) data = packed;
    else if (e.method === 8) {
      try {
        data = inflateRawSync(packed, { maxOutputLength: left + 1 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw tooBig();
        throw err;
      }
    } else throw unreadable();
    left -= data.length;
    if (left < 0) throw tooBig();
    check?.(e.name.toString("utf8"), data);
    return { name: e.name, data };
  });
  return storedZip(parts);
}

/** A zip that stores its parts as they are, with true sizes. */
function storedZip(parts: Part[]): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of parts) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    // Version needed, flags, method, time, date, CRC, sizes and name length are the same as above.
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    files.push(local, name, data);
    directory.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const size = directory.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}
