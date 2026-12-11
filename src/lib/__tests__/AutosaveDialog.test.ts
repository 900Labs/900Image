import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import AutosaveDialog from '../components/AutosaveDialog.svelte';
import type { AutosaveEntry } from '../utils/storage';

const first: AutosaveEntry = {
  key: 'first',
  savedAt: Date.UTC(2026, 11, 12, 14),
  canvasWidth: 601,
  canvasHeight: 602,
  layerCount: 2,
};
const second = { ...first, key: 'second' };
const third = { ...first, key: 'third', canvasWidth: 702 };

function renderRecovery(entries: AutosaveEntry[], options: { busy?: boolean; returning?: boolean } = {}) {
  const props = {
    entries,
    busy: false,
    onrestore: vi.fn(),
    ondiscard: vi.fn(),
    onskip: vi.fn(),
    ...options,
  };
  return { ...render(AutosaveDialog, props), ...props };
}

describe('autosave recovery dialog', () => {
  it('distinguishes identical copies and dispatches the selected record', async () => {
    const { onrestore, ondiscard } = renderRecovery([first, second, third]);
    const picker = screen.getByRole('combobox', { name: 'Recovery copy' });
    const date = new Date(first.savedAt).toLocaleString('en');
    expect(screen.getByRole('option', { name: `Copy 1 · ${date} · 601 × 602 px · Layers: 2` })).toBeVisible();
    expect(screen.getByRole('option', { name: `Copy 2 · ${date} · 601 × 602 px · Layers: 2` })).toBeVisible();
    expect(picker).toHaveValue(first.key);

    await fireEvent.change(picker, { target: { value: second.key } });
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(ondiscard).toHaveBeenCalledExactlyOnceWith(second);

    await fireEvent.change(picker, { target: { value: third.key } });
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/702 × 602 px/);
    await fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(onrestore).toHaveBeenCalledExactlyOnceWith(third);
  });

  it('selects a remaining copy if the selection disappears', async () => {
    const { rerender, onrestore } = renderRecovery([first, second, third]);
    const picker = screen.getByRole('combobox', { name: 'Recovery copy' });
    await fireEvent.change(picker, { target: { value: third.key } });
    await rerender({ entries: [first, second] });

    expect(picker).toHaveValue(first.key);
    await fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(onrestore).toHaveBeenCalledExactlyOnceWith(first);
  });

  it('keeps the single-copy display and gives Start fresh its own action', async () => {
    const { onskip, onrestore, ondiscard } = renderRecovery([first]);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Recover Previous Session?' })).toHaveAccessibleDescription(/Layers: 2. Dimensions: 601 × 602 px./);
    expect(screen.getByRole('button', { name: 'Restore' })).toHaveAttribute('data-dialog-focus');
    await fireEvent.click(screen.getByRole('button', { name: 'Start fresh' }));

    expect(onskip).toHaveBeenCalledOnce();
    expect(onrestore).not.toHaveBeenCalled();
    expect(ondiscard).not.toHaveBeenCalled();
  });

  it('disables the picker and actions while recovery is busy', () => {
    renderRecovery([first, second], { busy: true });
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.getAllByRole('button').every((button) => button.hasAttribute('disabled'))).toBe(true);
  });

  it('makes Cancel the initial action when the reopened recovery dialog has no copies', async () => {
    const { onskip } = renderRecovery([], { returning: true });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveAttribute('data-dialog-focus');
    expect(cancel).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Start fresh' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeDisabled();

    await fireEvent.click(cancel);
    expect(onskip).toHaveBeenCalledOnce();
  });
});
