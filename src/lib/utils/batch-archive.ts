import type { BatchResult } from './batch';
import { LIMITS, ResourceLimitError } from './limits';

const LOCAL_BYTES = 30;
const DIRECTORY_BYTES = 46;
const END_BYTES = 22;
const NAME_BYTES = 240;
const READ_BYTES = 256 * 1024;
const UTF8 = 0x0800;
const DOS_DATE = 0x0021; // 1980-01-01. Time, extras and attributes are zero.
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

interface Entry {
  name: Uint8Array<ArrayBuffer>;
  blob: Blob;
  offset: number;
}

export function nameBatchOutputs(results: readonly BatchResult[]): BatchResult[] {
  const successful = results.reduce((count, result) => count + Number(result.success), 0);
  if (successful < 2) return results.slice();

  const entryName = createEntryNamer(new TextEncoder());
  return results.map((result) => {
    if (!result.success) return result;
    const filename = entryName(result.filename);
    return filename === result.filename ? result : { ...result, filename };
  });
}

export async function createBatchArchive(results: readonly BatchResult[], signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const entries: Entry[] = [];
  const encoder = new TextEncoder();
  const entryName = createEntryNamer(encoder);
  let payloadBytes = 0;
  let localBytes = 0;
  let directoryBytes = 0;

  // Validate the retained outputs before doing any Blob reads. The file and
  // filename limits also bound the directory and header overhead.
  for (const { success, filename, blob } of results) {
    if (!success) continue;
    if (entries.length >= LIMITS.maxBatchFiles) throw new ResourceLimitError('Too many files in the batch archive.');
    payloadBytes += blob.size;
    if (!Number.isSafeInteger(blob.size) || blob.size < 0 || payloadBytes > LIMITS.maxBatchOutputBytes) {
      throw new ResourceLimitError('Batch archive is too large.');
    }
    const name = encoder.encode(entryName(filename));
    entries.push({ blob, name, offset: localBytes });
    localBytes += LOCAL_BYTES + name.length + blob.size;
    directoryBytes += DIRECTORY_BYTES + name.length;
  }
  if (entries.length === 0) throw new Error('No successful images to archive.');
  if (localBytes + directoryBytes + END_BYTES >= 0xffffffff) throw new ResourceLimitError('Batch archive is too large.');

  const files: BlobPart[] = [];
  const directory: BlobPart[] = [];
  for (const entry of entries) {
    const crc = await blobCrc32(entry.blob, signal);
    // Keep references to the original data. Only the small headers and CRC
    // read slices are materialized as byte arrays.
    files.push(entryHeader(entry, crc, false), entry.blob);
    directory.push(entryHeader(entry, crc, true));
  }

  const end = new Uint8Array(END_BYTES);
  const record = new DataView(end.buffer);
  record.setUint32(0, 0x06054b50, true);
  record.setUint16(8, entries.length, true);
  record.setUint16(10, entries.length, true);
  record.setUint32(12, directoryBytes, true);
  record.setUint32(16, localBytes, true);
  signal?.throwIfAborted();
  return new Blob([...files, ...directory, end], { type: 'application/zip' });
}

function createEntryNamer(encoder: TextEncoder): (filename: string) => string {
  const names = new Set<string>();
  const buffer = new Uint8Array(NAME_BYTES);

  return (filename) => {
    const leaf = (filename.split(/[\\/\u2044\u2215\uff0f\uff3c]/u).at(-1) ?? '').replace(/^[a-z]:/i, '');
    const clean = leaf.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029<>:"|?*]/gu, '_').trimEnd();
    const extension = clean.match(/\.(?:png|jpe?g|webp)$/i)?.[0];
    if (!extension) throw new Error('Batch outputs must be PNG, JPEG or WebP images.');
    let stem = clean.slice(0, -extension.length).replace(/^[.\s]+|[.\s]+$/gu, '') || 'image';
    let serial = 1;
    for (;;) {
      const suffix = serial === 1 ? '' : ` (${serial})`;
      const { read } = encoder.encodeInto(stem, buffer.subarray(0, NAME_BYTES - extension.length - suffix.length));
      const basename = stem.slice(0, read).replace(/[.\s]+$/gu, '') + suffix;
      // Truncation can expose a device name previously followed by a longer label.
      const firstWord = basename.split('.', 1)[0].trimEnd();
      if (/^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[1-9¹²³])$/i.test(firstWord)) {
        stem = '_' + stem;
        continue;
      }

      const name = basename + extension;
      // Conservatively group aliases such as ß/SS and Greek sigma variants.
      const key = name.toLowerCase().toUpperCase().normalize('NFC');
      if (!names.has(key)) {
        names.add(key);
        return name;
      }
      serial++;
    }
  };
}

async function blobCrc32(blob: Blob, signal?: AbortSignal): Promise<number> {
  let crc = 0xffffffff;
  for (let start = 0; start < blob.size; start += READ_BYTES) {
    signal?.throwIfAborted();
    const end = Math.min(start + READ_BYTES, blob.size);
    const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    signal?.throwIfAborted();
    if (bytes.length !== end - start) throw new Error('Could not read the batch image.');
    for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function entryHeader(entry: Entry, crc: number, directory: boolean): Uint8Array<ArrayBuffer> {
  const base = directory ? DIRECTORY_BYTES : LOCAL_BYTES;
  const header = new Uint8Array(base + entry.name.length);
  const record = new DataView(header.buffer);
  record.setUint32(0, directory ? 0x02014b50 : 0x04034b50, true);
  if (directory) {
    record.setUint16(4, 20, true); // Made by ZIP 2.0, generic DOS attributes.
    record.setUint32(42, entry.offset, true);
  }
  const start = directory ? 6 : 4;
  record.setUint16(start, 20, true);
  record.setUint16(start + 2, UTF8, true);
  record.setUint16(start + 8, DOS_DATE, true);
  record.setUint32(start + 10, crc, true);
  record.setUint32(start + 14, entry.blob.size, true);
  record.setUint32(start + 18, entry.blob.size, true);
  record.setUint16(start + 22, entry.name.length, true);
  header.set(entry.name, base);
  return header;
}
