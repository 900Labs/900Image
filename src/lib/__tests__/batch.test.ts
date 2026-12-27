import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import BatchDialog from '../components/BatchDialog.svelte';
import { defaultBatchOptions, processImageFile, type BatchOptions, type BatchFormat, type BatchResult } from '../utils/batch';
import * as batch from '../utils/batch';
import * as archive from '../utils/batch-archive';
import * as downloads from '../utils/download';
import { WEBP_UNAVAILABLE_MESSAGE } from '../utils/canvas-encoder';
import * as image from '../utils/image';
import { bytesToDataUrl, fixtureFile, RASTER_FIXTURES } from './binary-fixtures';

const png = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/png')!;
const webp = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/webp')!;

afterEach(() => vi.restoreAllMocks());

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

  it('disables only the WebP option when the canvas probe falls back to PNG', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(bytesToDataUrl(png.bytes, png.mimeType));
    render(BatchDialog, { onclose: vi.fn() });

    expect(screen.getByRole('option', { name: 'WebP' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'PNG' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'JPEG' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Format' })).toHaveAccessibleDescription(WEBP_UNAVAILABLE_MESSAGE);
  });

  it('allows WebP when the canvas probe returns that MIME type', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(bytesToDataUrl(webp.bytes, webp.mimeType));
    render(BatchDialog, { onclose: vi.fn() });

    expect(screen.getByRole('option', { name: 'WebP' })).toBeEnabled();
    expect(screen.queryByText(WEBP_UNAVAILABLE_MESSAGE)).not.toBeInTheDocument();
  });

  it('returns a failed result without a downloadable blob when WebP is substituted with PNG', async () => {
    const img = new Image(2, 2);
    vi.spyOn(image, 'loadImageFromFile').mockResolvedValue(img);
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(fixtureFile(png));
    });

    const result = await processImageFile(fixtureFile(png), { ...defaultBatchOptions, format: 'webp' });

    expect(toBlob.mock.calls[0][1]).toBe('image/webp');
    expect(result.success).toBe(false);
    expect(result.blob.size).toBe(0);
    expect(result.filename).toBe(png.name);
    expect(result.error).toBe(WEBP_UNAVAILABLE_MESSAGE);
  });
});

describe('batch result downloads', () => {
  function renderBatch() {
    const { container } = render(BatchDialog, { onclose: vi.fn() });
    const input = container.querySelector<HTMLInputElement>('#batch-file-input')!;
    return (...names: string[]) => fireEvent.change(input, {
      target: { files: names.map(name => new File([fixtureFile(png)], name, { type: 'image/png' })) },
    });
  }

  function imageResult(filename: string): BatchResult {
    return { filename, blob: new Blob([filename], { type: 'image/jpeg' }), success: true };
  }

  function pending<T>() {
    let finish!: (value: T) => void;
    const promise = new Promise<T>(resolve => { finish = resolve; });
    return { promise, finish };
  }

  const zipButton = () => screen.getByRole('button', { name: 'Download All (ZIP)' });
  const start = () => fireEvent.click(screen.getByRole('button', { name: 'Process' }));

  it('creates one archive after all files finish and downloads only successful results', async () => {
    const first = imageResult('first.jpeg');
    const second = imageResult('second.jpeg');
    const last = pending<BatchResult>();
    const pendingZip = pending<Blob>();
    const zip = new Blob(['archive'], { type: 'application/zip' });
    const convert = vi.spyOn(batch, 'processImageFile')
      .mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockReturnValueOnce(last.promise);
    const createArchive = vi.spyOn(archive, 'createBatchArchive').mockReturnValueOnce(pendingZip.promise);
    const request = vi.spyOn(downloads, 'requestDownload').mockImplementation(() => {});
    const upload = renderBatch();
    await upload('first.png', 'second.png', 'broken.png');
    await start();

    await waitFor(() => expect(convert).toHaveBeenCalledTimes(3));
    expect(createArchive).not.toHaveBeenCalled();
    expect(zipButton()).toBeDisabled();
    expect(request).not.toHaveBeenCalled();
    const picker = screen.getByRole('button', { name: 'Click to select files or drag and drop them here' });
    expect(picker).toBeDisabled();
    await upload('ignored.png');
    expect(screen.getByText('Files (3)')).toBeInTheDocument();

    last.finish({ filename: 'broken.png', blob: new Blob(), success: false, error: 'Could not decode this image' });
    await waitFor(() => expect(createArchive).toHaveBeenCalledExactlyOnceWith([first, second], expect.any(AbortSignal)));
    expect(zipButton()).toBeDisabled();
    expect(request).not.toHaveBeenCalled();

    pendingZip.finish(zip);
    await waitFor(() => expect(zipButton()).toBeEnabled());
    expect(picker).toBeEnabled();
    expect(screen.getByText('Results (2/3)')).toBeInTheDocument();
    expect(screen.getByText('Could not decode this image')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download broken.png' })).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Download second.jpeg' }));
    await fireEvent.click(zipButton());

    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toBe(second.blob);
    expect(request.mock.calls[0][1]).toBe(second.filename);
    expect(request.mock.calls[1][0]).toBe(zip);
    expect(request.mock.calls[1][1]).toBe('900Image.zip');
  });

  it('clears the previous ZIP and result rows when the selected files change', async () => {
    const replacement = imageResult('replacement.jpeg');
    vi.spyOn(batch, 'processImageFile')
      .mockResolvedValueOnce(imageResult('old-a.jpeg')).mockResolvedValueOnce(imageResult('old-b.jpeg'))
      .mockResolvedValueOnce(replacement);
    const createArchive = vi.spyOn(archive, 'createBatchArchive')
      .mockResolvedValueOnce(new Blob(['old archive'], { type: 'application/zip' }));
    const request = vi.spyOn(downloads, 'requestDownload').mockImplementation(() => {});
    const upload = renderBatch();
    await upload('old-a.png', 'old-b.png');
    await start();
    await waitFor(() => expect(zipButton()).toBeEnabled());

    await upload('replacement.png');
    expect(screen.queryByRole('button', { name: 'Download All (ZIP)' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download old-a.jpeg' })).not.toBeInTheDocument();
    await start();
    const single = await screen.findByRole('button', { name: 'Download All' });
    await waitFor(() => expect(single).toBeEnabled());
    await fireEvent.click(single);

    expect(createArchive).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(replacement.blob);
    expect(request.mock.calls[0][1]).toBe(replacement.filename);
  });

  it('keeps individual downloads usable when the ZIP cannot be built', async () => {
    const first = imageResult('first.jpeg');
    const second = imageResult('second.jpeg');
    vi.spyOn(batch, 'processImageFile').mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    vi.spyOn(archive, 'createBatchArchive').mockRejectedValueOnce(new Error('Could not build archive'));
    const request = vi.spyOn(downloads, 'requestDownload').mockImplementation(() => {});
    const upload = renderBatch();
    await upload('first.png', 'second.png');
    await start();

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the ZIP');
    expect(zipButton()).toBeDisabled();
    expect(request).not.toHaveBeenCalled();
    for (const result of [first, second]) {
      await fireEvent.click(screen.getByRole('button', { name: 'Download ' + result.filename }));
    }
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toBe(first.blob);
    expect(request.mock.calls[0][1]).toBe(first.filename);
    expect(request.mock.calls[1][0]).toBe(second.blob);
    expect(request.mock.calls[1][1]).toBe(second.filename);
  });
});
