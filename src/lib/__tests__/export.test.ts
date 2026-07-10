import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportImage, type ExportFormat } from '../utils/export';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('image export', () => {
  it.each(['png', 'jpeg', 'webp'] satisfies ExportFormat[])('requests browser encoding for %s', async (format) => {
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, mimeType) => {
      callback(new Blob([format], { type: String(mimeType) }));
    });

    const blob = await exportImage([], 2, 2, {
      format,
      quality: 85,
      flatten: true,
      activeLayer: null,
      resizeWidth: null,
      resizeHeight: null,
    });

    expect(blob.type).toBe(`image/${format}`);
    expect(toBlob).toHaveBeenCalledOnce();
    expect(toBlob.mock.calls[0][1]).toBe(`image/${format}`);
    expect(toBlob.mock.calls[0][2]).toBe(format === 'png' ? undefined : 0.85);
  });
});
