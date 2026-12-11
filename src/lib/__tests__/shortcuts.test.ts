import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import App from '../../App.svelte';
import { editor } from '../stores/editor.svelte';
import * as storage from '../utils/storage';

describe('editor keyboard and mobile controls', () => {
  beforeEach(() => {
    vi.spyOn(storage, 'listAutosaves').mockResolvedValue([]);
    editor.setTool('move');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['ctrlKey', 'metaKey'])('supports shifted redo and paste in place with %s', async modifier => {
    const redo = vi.spyOn(editor, 'redo').mockImplementation(() => {});
    const paste = vi.spyOn(editor, 'pasteClipboard').mockImplementation(() => {});
    render(App);
    const previous = editor.clipboard;
    try {
      editor.clipboard = new ImageData(2, 2);
      await fireEvent.keyDown(window, { key: 'Z', shiftKey: true, [modifier]: true });
      await fireEvent.keyDown(window, { key: 'V', shiftKey: true, [modifier]: true });
      expect(redo).toHaveBeenCalledOnce();
      expect(paste).toHaveBeenCalledWith(true);
    } finally {
      editor.clipboard = previous;
    }
  });

  it('respects fields, browser shortcuts and composition before switching tools', async () => {
    const { container } = render(App);
    await fireEvent.keyDown(container.querySelector('select')!, { key: 'b' });
    await fireEvent.keyDown(window, { key: 'r', ctrlKey: true });
    await fireEvent.keyDown(window, { key: 'w', isComposing: true });
    expect(editor.tool).toBe('move');
    await fireEvent.keyDown(window, { key: 'd' });
    expect(editor.tool).toBe('gradient');
  });

  it.each([
    ['Export', 'Export Image'],
    ['Resize', 'Resize Canvas'],
    ['New', 'New Canvas'],
    ['Free Rotate', 'Rotate'],
    ['Batch Processing', 'Batch Processing'],
    ['Print', 'Print'],
    ['Image Information', 'Image Information'],
  ])('moves focus into %s, blocks editor shortcuts and restores focus on Escape', async (triggerName, title) => {
    editor.newCanvas(2, 2);
    const undo = vi.spyOn(editor, 'undo').mockImplementation(() => {});
    const paste = vi.spyOn(editor, 'pasteFromClipboard').mockResolvedValue();
    const { getByRole, queryByRole } = render(App);
    const trigger = getByRole('button', { name: triggerName });
    const shell = trigger.closest<HTMLElement>('.editor-shell')!;
    trigger.focus();
    await fireEvent.click(trigger);

    const dialog = getByRole('dialog', { name: title });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(shell.inert).toBe(true);
    await fireEvent.keyDown(window, { key: 'b' });
    await fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    await fireEvent.paste(window, { clipboardData: { items: [] } });
    expect(editor.tool).toBe('move');
    expect(undo).not.toHaveBeenCalled();
    expect(paste).not.toHaveBeenCalled();

    await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(shell.inert).toBe(false);
  });

  it('places the Info trigger in the status bar and restores focus after Close', async () => {
    const { getByRole, queryByRole } = render(App);
    const trigger = within(getByRole('contentinfo')).getByRole('button', { name: 'Image Information' });
    await fireEvent.click(trigger);
    const info = getByRole('dialog', { name: 'Image Information' });
    const close = within(info).getByRole('button', { name: 'Close' });
    expect(close).toHaveFocus();
    const canvasShortcut = vi.fn();
    window.addEventListener('keydown', canvasShortcut);
    try {
      await fireEvent.keyDown(close, { key: 'Enter' });
      await fireEvent.keyDown(window, { key: 'Enter' });
      expect(canvasShortcut).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', canvasShortcut);
    }
    await fireEvent.click(close);
    expect(queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('focuses Restore first, keeps Tab in recovery, and preserves autosave on Escape', async () => {
    vi.mocked(storage.listAutosaves).mockResolvedValue([
      { key: 'autosave', savedAt: 0, canvasWidth: 2, canvasHeight: 2, layerCount: 0 },
    ]);
    vi.spyOn(storage, 'loadAutosave').mockResolvedValue({
      version: 1, canvasWidth: 2, canvasHeight: 2, layers: [], activeLayerId: null, savedAt: 0,
    });
    const restore = vi.spyOn(editor, 'restoreAutosave').mockResolvedValue();
    const discard = vi.spyOn(storage, 'clearAutosave').mockResolvedValue(true);
    const { findByRole, queryByRole, getByRole } = render(App);
    const recovery = await findByRole('dialog', { name: 'Recover Previous Session?' });
    const restoreButton = within(recovery).getByRole('button', { name: 'Restore' });
    const skipButton = within(recovery).getByRole('button', { name: 'Start fresh' });
    expect(recovery).toHaveAttribute('aria-modal', 'true');
    expect(restoreButton).toHaveFocus();

    await fireEvent.keyDown(restoreButton, { key: 'Tab' });
    expect(skipButton).toHaveFocus();
    await fireEvent.keyDown(skipButton, { key: 'Tab', shiftKey: true });
    expect(restoreButton).toHaveFocus();
    await fireEvent.keyDown(restoreButton, { key: 'Escape' });
    await fireEvent.keyDown(window, { key: 'b' });
    expect(recovery).toBeInTheDocument();
    expect(discard).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(editor.tool).toBe('move');

    await fireEvent.click(restoreButton);
    expect(restore).toHaveBeenCalledOnce();
    expect(queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(getByRole('main')).toHaveFocus());
  });

  it('keeps the active tool mounted across mobile panel toggles', async () => {
    const { container } = render(App);
    const toggle = container.querySelector('[aria-controls="editor-panels"]')!;
    const inspector = container.querySelector('#editor-panels');
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(inspector).toHaveClass('hidden-panel');
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelector('#editor-panels')).toBe(inspector);
  });
});
