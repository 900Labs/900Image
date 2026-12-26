import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import App from '../../App.svelte';
import { editor } from '../stores/editor.svelte';
import * as storage from '../utils/storage';
import * as recovery from '../utils/recovery-restore';
import { BitmapRecovery } from '../utils/project';
import { formatShortcut, readToolShortcuts, saveToolShortcuts } from '../utils/shortcuts';

describe('editor keyboard and mobile controls', () => {
  beforeEach(() => {
    vi.spyOn(storage, 'listAutosaves').mockResolvedValue([]);
    editor.setTool('move');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('displays the correct keyboard modifier for each platform', () => {
    expect(formatShortcut('Ctrl+Shift+Z', 'MacIntel')).toBe('⌘⇧Z');
    expect(formatShortcut('Ctrl++', 'MacIntel')).toBe('⌘+');
    expect(formatShortcut('Ctrl+S', 'Linux x86_64')).toBe('Ctrl+S');
    expect(formatShortcut('Ctrl+S', 'Win32')).toBe('Ctrl+S');
  });

  it('keeps shortcut preferences usable when storage is denied', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage disabled'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });
    expect(readToolShortcuts()).toBe(true);
    expect(() => saveToolShortcuts(false)).not.toThrow();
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

  it('uses the physical letter for non-Latin layouts and the typed letter on Latin layouts', async () => {
    const undo = vi.spyOn(editor, 'undo').mockImplementation(() => {});
    const { container } = render(App);
    await fireEvent.keyDown(window, { key: 'لا', code: 'KeyB' });
    expect(editor.tool).toBe('brush');
    await fireEvent.keyDown(window, { key: 'स्', code: 'KeyE' });
    expect(editor.tool).toBe('eraser');
    await fireEvent.keyDown(window, { key: 'z', code: 'KeyW' });
    expect(editor.tool).toBe('eraser');
    await fireEvent.keyDown(window, { key: 'ئ', code: 'KeyZ', ctrlKey: true });
    expect(undo).toHaveBeenCalledOnce();
    for (const extra of [{ isComposing: true }, { altKey: true }, { key: 'Dead' }, { key: 'Process' }]) {
      await fireEvent.keyDown(window, { key: 'ق', code: 'KeyR', ...extra });
    }
    await fireEvent.keyDown(container.querySelector('select')!, { key: 'ق', code: 'KeyR' });
    expect(editor.tool).toBe('eraser');
  });

  it('allows single-letter shortcuts to be turned off across reloads while retaining Undo', async () => {
    const undo = vi.spyOn(editor, 'undo').mockImplementation(() => {});
    const toggle = { name: 'Single-letter shortcuts' };
    const initial = render(App);
    try {
      await fireEvent.click(initial.getByRole('checkbox', toggle));
      await fireEvent.keyDown(window, { key: 'b' });
      expect(editor.tool).toBe('move');
      initial.unmount();
      const { getByRole } = render(App);
      expect(getByRole('checkbox', toggle)).not.toBeChecked();
      await fireEvent.keyDown(window, { key: 'ق', code: 'KeyR' });
      expect(editor.tool).toBe('move');
      await fireEvent.keyDown(window, { key: 'z', metaKey: true });
      expect(undo).toHaveBeenCalledOnce();
      await fireEvent.click(getByRole('checkbox', toggle));
      await fireEvent.keyDown(window, { key: 'b' });
      expect(editor.tool).toBe('brush');
    } finally {
      localStorage.removeItem('900image.toolShortcuts');
    }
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
    await waitFor(() => expect(queryByRole('dialog')).not.toBeInTheDocument());
    expect(restore).toHaveBeenCalledOnce();
    await waitFor(() => expect(getByRole('main')).toHaveFocus());
  });

  it('closes worker images without replacing intervening edits while Restore is pending', async () => {
    const entry = { key: 'autosave:test', savedAt: 123, canvasWidth: 4000, canvasHeight: 2000, layerCount: 1 };
    vi.mocked(storage.listAutosaves).mockResolvedValue([entry]);
    let finish!: (value: BitmapRecovery) => void;
    vi.spyOn(recovery, 'loadRecovery').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const restore = vi.spyOn(editor, 'restoreAutosave').mockResolvedValue();
    const { findByRole } = render(App);
    const dialog = await findByRole('dialog', { name: 'Recover Previous Session?' });
    const button = within(dialog).getByRole('button', { name: 'Restore' });
    await fireEvent.click(button);
    expect(recovery.loadRecovery).toHaveBeenCalledWith(entry);
    expect(button).toBeDisabled();

    const paint = { width: 4000, height: 2000, close: vi.fn() };
    const mask = { ...paint, close: vi.fn() };
    editor.markDocumentChanged();
    finish(new BitmapRecovery({
      version: 1, savedAt: 123, canvasWidth: 4000, canvasHeight: 2000, activeLayerId: 'image',
      layers: [{ id: 'image', name: 'Image', width: 4000, height: 2000, x: 0, y: 0,
        opacity: 1, visible: true, blendMode: 'normal', paint, mask }],
    }));
    await waitFor(() => expect(button).toBeEnabled());
    expect(restore).not.toHaveBeenCalled();
    expect(paint.close).toHaveBeenCalledOnce();
    expect(mask.close).toHaveBeenCalledOnce();
    expect(editor.isDirty).toBe(true);
    expect(dialog).toBeInTheDocument();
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
