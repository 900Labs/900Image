import { describe, it, expect } from 'vitest';
import { defaultBatchOptions, processImageFile, type BatchOptions, type BatchFormat } from '../utils/batch';

describe('batch processing', () => {
  it('defaultBatchOptions has sensible defaults', () => {
    expect(defaultBatchOptions.resizeEnabled).toBe(false);
    expect(defaultBatchOptions.resizeWidth).toBe(800);
    expect(defaultBatchOptions.resizeHeight).toBe(600);
    expect(defaultBatchOptions.format).toBe('jpeg');
    expect(defaultBatchOptions.quality).toBe(90);
    expect(defaultBatchOptions.maintainAspect).toBe(true);
    expect(defaultBatchOptions.adjustmentsEnabled).toBe(false);
    expect(defaultBatchOptions.brightness).toBe(0);
    expect(defaultBatchOptions.contrast).toBe(0);
    expect(defaultBatchOptions.saturation).toBe(0);
  });

  it('BatchOptions interface accepts all valid formats', () => {
    const png: BatchFormat = 'png';
    const jpeg: BatchFormat = 'jpeg';
    const webp: BatchFormat = 'webp';
    expect(png).toBe('png');
    expect(jpeg).toBe('jpeg');
    expect(webp).toBe('webp');
  });

  it('BatchOptions can be cloned from defaults', () => {
    const opts: BatchOptions = { ...defaultBatchOptions, resizeEnabled: true, resizeWidth: 100 };
    expect(opts.resizeEnabled).toBe(true);
    expect(opts.resizeWidth).toBe(100);
    expect(defaultBatchOptions.resizeEnabled).toBe(false);
  });

  it('BatchResult success and error shapes', () => {
    const success = { filename: 'test.png', blob: new Blob([]), success: true };
    const failure = { filename: 'bad.png', blob: new Blob([]), success: false, error: 'some error' };
    expect(success.success).toBe(true);
    expect(failure.success).toBe(false);
    expect(failure.error).toBeDefined();
  });

  it('rejects spoofed image contents before batch decoding', async () => {
    const file = new File([new Uint8Array([0x3c, 0x73, 0x76, 0x67])], 'spoof.png', { type: 'image/png' });

    const result = await processImageFile(file, defaultBatchOptions);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/supported format/);
  });
});
