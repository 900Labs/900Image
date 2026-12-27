// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { BatchResult } from '../utils/batch';
import { createBatchArchive, nameBatchOutputs } from '../utils/batch-archive';
import { LIMITS, ResourceLimitError } from '../utils/limits';

function result(filename: string, data: BlobPart = filename): BatchResult {
  return { filename, blob: new Blob([data]), success: true };
}

function crc32(data: Uint8Array): number {
  let remainder = 0xffffffff;
  for (const byte of data) {
    remainder ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      remainder = (remainder >>> 1) ^ ((remainder & 1) * 0xedb88320);
    }
  }
  return (~remainder) >>> 0;
}

function readZip(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const word = (offset: number) => view.getUint16(offset, true);
  const dword = (offset: number) => view.getUint32(offset, true);
  const text = new TextDecoder('utf-8', { fatal: true });
  const end = buffer.byteLength - 22;
  expect(dword(end)).toBe(0x06054b50);
  expect([word(end + 4), word(end + 6), word(end + 20)]).toEqual([0, 0, 0]);
  const count = word(end + 10);
  expect(word(end + 8)).toBe(count);
  const directoryStart = dword(end + 16);
  expect(directoryStart + dword(end + 12)).toBe(end);

  let directory = directoryStart;
  let file = 0;
  const entries = [];
  for (let number = 0; number < count; number++) {
    expect(dword(directory)).toBe(0x02014b50);
    expect(dword(file)).toBe(0x04034b50);
    expect(dword(directory + 42)).toBe(file);
    for (const start of [directory + 6, file + 4]) {
      // Extraction version, UTF-8, STORE, midnight, 1980-01-01.
      expect([word(start), word(start + 2), word(start + 4), word(start + 6), word(start + 8)])
        .toEqual([20, 0x0800, 0, 0, 33]);
    }
    expect(Array.from(new Uint8Array(buffer, directory + 30, 12))).toEqual(Array(12).fill(0));
    expect(word(file + 28)).toBe(0);
    const nameBytes = word(directory + 28);
    expect(word(file + 26)).toBe(nameBytes);
    const name = text.decode(new Uint8Array(buffer, directory + 46, nameBytes));
    expect(text.decode(new Uint8Array(buffer, file + 30, nameBytes))).toBe(name);
    const size = dword(directory + 24);
    expect([dword(directory + 20), dword(file + 18), dword(file + 22)]).toEqual([size, size, size]);
    const data = new Uint8Array(buffer, file + 30 + nameBytes, size);
    const crc = crc32(data);
    expect([dword(directory + 16), dword(file + 14)]).toEqual([crc, crc]);
    entries.push({ name, nameBytes, crc, data });
    file += 30 + nameBytes + size;
    directory += 46 + nameBytes;
  }
  expect(file).toBe(directoryStart);
  expect(directory).toBe(end);
  return entries;
}

describe('createBatchArchive', () => {
  it('writes deterministic stored ZIP entries with original bytes and skips failed files', async () => {
    const inputs = [
      result('sample.png', '123456789'),
      { ...result('bad.txt'), success: false },
      result('prov.webp', new Uint8Array([0x00, 0x8f, 0xff])),
    ];
    const archive = await createBatchArchive(inputs);
    expect(archive.type).toBe('application/zip');
    const binary = await archive.arrayBuffer();
    const [first, second] = readZip(binary);
    expect(first.name).toBe('sample.png');
    expect(first.crc).toBe(0xcbf43926);
    expect(new TextDecoder().decode(first.data)).toBe('123456789');
    expect(second.name).toBe('prov.webp');
    expect(Array.from(second.data)).toEqual([0x00, 0x8f, 0xff]);
    expect(await (await createBatchArchive(inputs)).arrayBuffer()).toEqual(binary);
  });

  it('uses safe flat NFC names with unique case-insensitive and truncated variants', async () => {
    const longStem = '🎨'.repeat(90);
    const inputs = [
      '../private/e\u0301.png',
      'C:\\private\\É (2).PNG',
      '../../É.PNG',
      'Straße.jpeg',
      'STRASSE.JPEG',
      'C:AUX .jpeg',
      'COM¹.webp',
      'NUL.backup.png',
      'private\u2215pic\u0000\u202e?.png',
      '.png',
      longStem + 'A.png',
      longStem + 'B.png',
    ];
    const archive = await createBatchArchive(inputs.map((name) => result(name, 'x')));
    const entries = readZip(await archive.arrayBuffer());
    expect(entries.map(({ name }) => name)).toEqual([
      'é.png', 'É (2).PNG', 'É (3).PNG', 'Straße.jpeg', 'STRASSE (2).JPEG',
      '_AUX.jpeg', '_COM¹.webp', '_NUL.backup.png', 'pic___.png', 'image.png',
      '🎨'.repeat(59) + '.png', '🎨'.repeat(58) + ' (2).png',
    ]);
    expect(entries.every(({ nameBytes }) => nameBytes <= 240)).toBe(true);
  });

  it('enforces the retained-file count before reading and ignores unsuccessful outputs', async () => {
    const inputs = Array.from({ length: LIMITS.maxBatchFiles }, (_, i) => result(`item-${i}.png`, 'x'));
    const firstRead = vi.spyOn(inputs[0].blob, 'slice');
    await expect(createBatchArchive([...inputs, result('extra.png')])).rejects.toBeInstanceOf(ResourceLimitError);
    expect(firstRead).not.toHaveBeenCalled();

    const failed = { ...result('item-0.png'), success: false };
    const archive = await createBatchArchive([failed, ...inputs, failed]);
    expect(readZip(await archive.arrayBuffer())).toHaveLength(LIMITS.maxBatchFiles);
    await expect(createBatchArchive([failed])).rejects.toThrow('No successful images');
  });

  it('applies the byte limit to combined payloads before any reads and allows header overhead', async () => {
    const first = result('first.png', 'abc');
    const second = result('second.webp', 'defgh');
    const firstRead = vi.spyOn(first.blob, 'slice');
    const original = Object.getOwnPropertyDescriptor(LIMITS, 'maxBatchOutputBytes')!;
    Object.defineProperty(LIMITS, 'maxBatchOutputBytes', { ...original, value: 8 });
    try {
      await expect(createBatchArchive([first, second, result('extra.png', 'i')]))
        .rejects.toBeInstanceOf(ResourceLimitError);
      expect(firstRead).not.toHaveBeenCalled();
      const archive = await createBatchArchive([first, second]);
      expect(archive.size).toBeGreaterThan(8);
      expect(readZip(await archive.arrayBuffer()).map(({ data }) => data.length)).toEqual([3, 5]);
    } finally {
      Object.defineProperty(LIMITS, 'maxBatchOutputBytes', original);
    }
  });

  it('reads one bounded slice at a time and rejects if reading a later slice fails', async () => {
    const size = 256 * 1024;
    const bytes = new Uint8Array(size + 3);
    bytes.set([0xfd, 0xfe, 0xff], size);
    const first = result('big.png', bytes);
    const next = result('small.png', 'after');
    const slice = vi.spyOn(first.blob, 'slice');
    const readWhole = vi.spyOn(first.blob, 'arrayBuffer');
    const readNext = vi.spyOn(next.blob, 'slice');
    const archive = await createBatchArchive([first, next]);
    expect(slice.mock.calls).toEqual([[0, size], [size, size + 3]]);
    expect(readWhole).not.toHaveBeenCalled();
    const [entry] = readZip(await archive.arrayBuffer());
    expect(entry.data).toEqual(bytes);

    const secondSlice = first.blob.slice(size);
    slice.mockClear();
    readNext.mockClear();
    const error = new Error('Second slice could not be read');
    vi.spyOn(secondSlice, 'arrayBuffer').mockRejectedValue(error);
    slice.mockImplementationOnce((start, end) => Blob.prototype.slice.call(first.blob, start, end))
      .mockReturnValueOnce(secondSlice);
    await expect(createBatchArchive([first, next])).rejects.toBe(error);
    expect(slice.mock.calls).toEqual([[0, size], [size, size + 3]]);
    expect(readWhole).not.toHaveBeenCalled();
    expect(readNext).not.toHaveBeenCalled();
  });

  it.each([1, 256 * 1024 + 1])('stops after an abort during the first read of a %i-byte file', async (size) => {
    const controller = new AbortController();
    const file = result('cancel.png', new Uint8Array(size));
    const firstSlice = file.blob.slice(0, 256 * 1024);
    const slice = vi.spyOn(file.blob, 'slice').mockReturnValueOnce(firstSlice);
    vi.spyOn(firstSlice, 'arrayBuffer').mockImplementation(async () => {
      const buffer = await Blob.prototype.arrayBuffer.call(firstSlice);
      controller.abort();
      return buffer;
    });

    await expect(createBatchArchive([file], controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(slice).toHaveBeenCalledTimes(1);
    await expect(createBatchArchive([file], controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(slice).toHaveBeenCalledTimes(1);
  });
});

describe('nameBatchOutputs', () => {
  it('preserves a sole success and failed results, and assigns stable names matching the archive', async () => {
    const first = result('../folder/e\u0301.png');
    const failed = { ...result('É (2).PNG'), success: false };
    const single = nameBatchOutputs([failed, first]);
    expect(single[0]).toBe(failed);
    expect(single[1]).toBe(first);
    expect(single[1].filename).toBe('../folder/e\u0301.png');

    const sameName = result('É.PNG');
    const unchanged = result('already-safe.webp');
    const reservedAfterTruncation = result('PRN' + ' '.repeat(240) + 'label.jpeg');
    const inputs = [first, failed, sameName, unchanged, reservedAfterTruncation];
    const named = nameBatchOutputs(inputs);
    expect(named.map(({ filename }) => filename))
      .toEqual(['é.png', 'É (2).PNG', 'É (2).PNG', 'already-safe.webp', '_PRN.jpeg']);
    expect(named[0].blob).toBe(first.blob);
    expect(named[1]).toBe(failed);
    expect(named[2].blob).toBe(sameName.blob);
    expect(named[3]).toBe(unchanged);
    expect(first.filename).toBe('../folder/e\u0301.png');
    nameBatchOutputs(named).forEach((item, index) => expect(item).toBe(named[index]));

    const archive = await createBatchArchive(named);
    expect(readZip(await archive.arrayBuffer()).map(({ name }) => name))
      .toEqual(['é.png', 'É (2).PNG', 'already-safe.webp', '_PRN.jpeg']);
  });
});
