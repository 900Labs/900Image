import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App.svelte';
import { editor } from '../stores/editor.svelte';
import * as batch from '../utils/batch';
import * as imageExport from '../utils/export';
import * as storage from '../utils/storage';

describe('dialog accessibility', () => {
  beforeEach(() => {
    editor.newCanvas(2, 2);
    vi.spyOn(storage, 'listAutosaves').mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('focuses a native file-picker button and wraps around the batch dialog', async () => {
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Batch Processing' }));
    const dialog = screen.getByRole('dialog', { name: 'Batch Processing' });
    const picker = within(dialog).getByRole('button', { name: /select files/i });
    expect(picker.tagName).toBe('BUTTON');
    expect(picker).toHaveFocus();
    const inputClick = vi.spyOn(dialog.querySelector('input[type="file"]') as HTMLInputElement, 'click');
    await fireEvent.click(picker);
    expect(inputClick).toHaveBeenCalledOnce();

    const [headerClose, footerClose] = within(dialog).getAllByRole('button', { name: 'Close' });
    headerClose.focus();
    await fireEvent.keyDown(headerClose, { key: 'Tab', shiftKey: true });
    expect(footerClose).toHaveFocus();
    await fireEvent.keyDown(footerClose, { key: 'Tab' });
    expect(headerClose).toHaveFocus();
  });

  it('keeps focus in the batch file list or returns it to the picker after removal', async () => {
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Batch Processing' }));
    const dialog = screen.getByRole('dialog', { name: 'Batch Processing' });
    const filename = 'مسودة-2026.png';
    await fireEvent.change(dialog.querySelector('#batch-file-input')!, { target: { files: [
      new File([], filename, { type: 'image/png' }),
      new File([], 'second.png', { type: 'image/png' }),
    ] } });
    const { getByRole, getByText } = within(dialog);
    expect(getByText(filename).tagName).toBe('BDI');
    const first = getByRole('button', { name: `Remove ${filename}` });
    first.focus();
    await fireEvent.click(first);
    const second = getByRole('button', { name: 'Remove second.png' });
    expect(second).toHaveFocus();
    await fireEvent.click(second);
    expect(getByRole('button', { name: /select files/i })).toHaveFocus();
  });

  it('moves focus from Process to progress and then to the batch download action', async () => {
    let finish!: (value: batch.BatchResult) => void;
    vi.spyOn(batch, 'processImageFile').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Batch Processing' }));
    const dialog = screen.getByRole('dialog', { name: 'Batch Processing' });
    await fireEvent.change(dialog.querySelector('#batch-file-input')!, { target: { files: [
      new File([], 'sample.png', { type: 'image/png' }),
    ] } });
    const { getByRole, getByText } = within(dialog);
    const process = getByRole('button', { name: 'Process' });
    process.focus();
    await fireEvent.click(process);
    expect(process).toBeDisabled();
    expect(getByRole('group', { name: 'Processing…' })).toHaveFocus();
    finish({ filename: 'مسودة-2026.jpeg', blob: new Blob(['image']), success: true });
    await waitFor(() => expect(getByRole('button', { name: 'Download All' })).toHaveFocus());
    expect(getByText('مسودة-2026.jpeg').tagName).toBe('BDI');
  });

  it('keeps the export action focused while pending and permits retry after failure', async () => {
    let fail!: (reason: Error) => void;
    const encode = vi.spyOn(imageExport, 'exportImage')
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
      .mockRejectedValueOnce(new Error('Retry fixture'));
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Export Image' }));
    const submit = dialog.getByRole('button', { name: 'Export' });
    submit.focus();
    await fireEvent.click(submit);
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    expect(submit).toHaveFocus();
    await fireEvent.click(submit);
    expect(encode).toHaveBeenCalledOnce();
    fail(new Error('First export fixture'));
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-disabled', 'true'));
    expect(submit).toHaveFocus();
    await fireEvent.click(submit);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('names the numeric fields for export dimensions and rotation', async () => {
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const exportDialog = within(screen.getByRole('dialog', { name: 'Export Image' }));
    await fireEvent.click(exportDialog.getByRole('checkbox', { name: 'Resize on export' }));
    expect(exportDialog.getByRole('spinbutton', { name: 'Width' })).toBeVisible();
    expect(exportDialog.getByRole('spinbutton', { name: 'Height' })).toBeVisible();
    await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    await fireEvent.click(screen.getByRole('button', { name: 'Free Rotate' }));
    const rotateDialog = within(screen.getByRole('dialog', { name: 'Rotate' }));
    expect(rotateDialog.getByRole('spinbutton', { name: 'Rotation angle' })).toBeVisible();
    expect(rotateDialog.getByRole('slider', { name: 'Rotation angle' })).toBeVisible();
  });

  it.each([
    ['Export', 'Export Image'],
    ['Recover projects', 'Recover Previous Session?'],
  ])('restores focus to the %s trigger even when pointer activation did not focus it', async (name, title) => {
    render(App);
    const trigger = screen.getByRole('button', { name });
    expect(trigger).not.toHaveFocus();
    await fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: title });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(dialog).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('redirects programmatic focus from outside an active dialog', async () => {
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const dialog = screen.getByRole('dialog', { name: 'Export Image' });
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      outside.focus();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    } finally {
      outside.remove();
    }
  });

  it('keeps focus on the print preview toggle when the preview is hidden', async () => {
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Print' }));
    expect(dialog.getByRole('combobox', { name: 'Paper Size' })).toHaveFocus();
    const preview = dialog.getByRole('button', { name: 'Hide Preview' });
    preview.focus();
    await fireEvent.click(preview);
    expect(dialog.getByRole('button', { name: 'Show Preview' })).toHaveFocus();
    expect(preview).toHaveAttribute('aria-expanded', 'false');
    expect(dialog.queryByRole('img')).not.toBeInTheDocument();
  });

  it('keeps focus in recovery while all its actions are disabled', async () => {
    vi.mocked(storage.listAutosaves).mockResolvedValue([
      { key: 'autosave', savedAt: 0, canvasWidth: 2, canvasHeight: 2, layerCount: 0 },
    ]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let finish!: (value: null) => void;
    vi.spyOn(storage, 'loadAutosave').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(App);
    const dialog = await screen.findByRole('dialog', { name: 'Recover Previous Session?' });
    const restore = within(dialog).getByRole('button', { name: 'Restore' });
    await fireEvent.click(restore);
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(dialog).toHaveFocus();
    await fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(dialog).toHaveFocus();
    finish(null);
    await waitFor(() => expect(restore).toHaveFocus());
  });
});
