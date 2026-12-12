import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdjustmentsPanel from '../components/AdjustmentsPanel.svelte';
import CanvasArea from '../components/CanvasArea.svelte';
import LayerPanel from '../components/LayerPanel.svelte';
import Toolbar from '../components/Toolbar.svelte';
import { editor } from '../stores/editor.svelte';
import { i18n } from '../utils/i18n.svelte';

const button = (name: string) => screen.getByRole('button', { name });

function renderCanvas() {
  const { container } = render(CanvasArea);
  const canvas = container.querySelector('canvas')!;
  canvas.setPointerCapture = vi.fn();
  editor.setViewportSize(400, 300);
  return canvas;
}

function pointer(canvas: HTMLCanvasElement, type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, button: 0 });
  canvas.dispatchEvent(event);
}

describe('editor keyboard controls', () => {
  beforeEach(() => {
    i18n.setLocale('en');
    editor.newCanvas(100, 100);
    editor.addBlankLayer();
    editor.setTool('move');
  });

  it('pans and zooms from the focusable canvas and leaves Tab alone', async () => {
    const canvas = renderCanvas();
    canvas.focus();
    expect(canvas).toHaveFocus();
    expect(canvas).toHaveAttribute('tabindex', '0');
    const { panX, panY } = editor.viewport;

    await fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    await fireEvent.keyDown(canvas, { key: 'ArrowDown' });
    expect(editor.viewport.panX).toBe(panX - 40);
    expect(editor.viewport.panY).toBe(panY - 40);
    await fireEvent.keyDown(canvas, { key: '+' });
    expect(editor.zoom).toBe(1.25);
    await fireEvent.keyDown(canvas, { key: '-' });
    expect(editor.zoom).toBe(1);
    await fireEvent.keyDown(canvas, { key: 'Home' });
    expect(editor.viewport.panX).toBe(panX);
    expect(editor.viewport.panY).toBe(panY);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    expect(canvas.dispatchEvent(tab)).toBe(true);
  });

  it('lets Enter activate the crop Cancel button without applying the crop', async () => {
    const canvas = renderCanvas();
    editor.setPan(0, 0);
    editor.setTool('crop');
    pointer(canvas, 'pointerdown', 10, 10);
    pointer(canvas, 'pointermove', 60, 60);
    pointer(canvas, 'pointerup', 60, 60);

    const cancel = await screen.findByRole('button', { name: i18n.t('dialog.cancel') });
    cancel.focus();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    expect(cancel.dispatchEvent(enter)).toBe(true);
    expect(editor.width).toBe(100);
    await fireEvent.click(cancel, { detail: 0 });
    expect(editor.width).toBe(100);
    expect(canvas).toHaveFocus();
  });

  it('exposes a separate layer selection and keeps focus when reordering', async () => {
    const first = editor.activeLayer!;
    editor.addBlankLayer();
    const second = editor.activeLayer!;
    const { container } = render(LayerPanel);
    const firstButton = button(first.name);
    expect(firstButton).toHaveAttribute('aria-pressed', 'false');
    expect(button(second.name)).toHaveAttribute('aria-pressed', 'true');
    expect(firstButton.querySelector('button')).toBeNull();
    expect(container.querySelector('[draggable=true]')).toBe(button(second.name));

    firstButton.focus();
    await fireEvent.keyDown(firstButton, { key: 'ArrowUp', altKey: true });
    expect(container.querySelector('[draggable=true]')).toBe(firstButton);
    expect(firstButton).toHaveFocus();
    await fireEvent.keyDown(firstButton, { key: 'ArrowDown', altKey: true });
    expect(container.querySelector('[draggable=true]')).toBe(button(second.name));
    expect(firstButton).toHaveFocus();
  });

  it('hands off focus when keyboard actions add or remove a mask or delete the last layer', async () => {
    render(LayerPanel);
    const addMask = button(i18n.t('layer.maskAdd'));
    addMask.focus();
    await fireEvent.click(addMask, { detail: 0 });
    const paint = button(i18n.t('layer.maskPaint'));
    expect(paint).toHaveFocus();
    await fireEvent.click(paint, { detail: 0 });
    expect(paint).toHaveAttribute('aria-pressed', 'true');
    const reveal = button(i18n.t('layer.maskReveal'));
    reveal.focus();
    await fireEvent.click(reveal, { detail: 0 });
    expect(reveal).toHaveAttribute('aria-pressed', 'true');

    const removeMask = button(i18n.t('layer.maskRemove'));
    removeMask.focus();
    await fireEvent.click(removeMask, { detail: 0 });
    expect(addMask).toHaveFocus();

    const deleteLayer = button(i18n.t('layer.delete'));
    deleteLayer.focus();
    await fireEvent.click(deleteLayer, { detail: 0 });
    expect(button(i18n.t('layer.add'))).toHaveFocus();
  });

  it('announces the advanced adjustment disclosure and keeps slider names stable', async () => {
    render(AdjustmentsPanel);
    const disclosure = button(i18n.t('adjustments.advanced'));
    const brightness = screen.getByRole('slider', { name: i18n.t('adjustments.brightness') });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.input(brightness, { target: { value: '10' } });
    expect(brightness).toHaveAccessibleName(i18n.t('adjustments.brightness'));

    await fireEvent.click(disclosure);
    const panelId = disclosure.getAttribute('aria-controls');
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    const hue = screen.getByRole('slider', { name: i18n.t('adjustments.hue') });
    expect(panelId && document.getElementById(panelId)).toContainElement(hue);
  });

  it('updates tool hints when single-letter shortcuts are turned off', async () => {
    const toolbar = render(Toolbar, { toolShortcuts: true });
    const move = button(i18n.t('tool.move'));
    expect(move).toHaveAttribute('aria-keyshortcuts', 'V');
    expect(move).toHaveAttribute('title', i18n.t('shortcut.hint', { label: i18n.t('tool.move'), shortcut: 'V' }));
    await toolbar.rerender({ toolShortcuts: false });
    expect(move).not.toHaveAttribute('aria-keyshortcuts');
    expect(move).toHaveAttribute('title', i18n.t('tool.move'));
    expect(button(i18n.t('action.undo'))).toHaveAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
  });

  it('moves focus to the opposite history control at either end of history', async () => {
    while (editor.canUndo) editor.undo();
    editor.newCanvas(100, 100);
    render(Toolbar);
    const undo = button(i18n.t('action.undo'));
    const redo = button(i18n.t('action.redo'));

    undo.focus();
    await fireEvent.click(undo, { detail: 0 });
    expect(undo).toBeDisabled();
    expect(redo).toHaveFocus();

    await fireEvent.click(redo, { detail: 0 });
    expect(redo).toBeDisabled();
    expect(undo).toHaveFocus();
  });

  it('returns to the canvas when a history activation leaves both controls disabled', async () => {
    const canvas = document.createElement('main');
    canvas.id = 'editor-canvas';
    canvas.tabIndex = -1;
    document.body.appendChild(canvas);
    const failUndo = vi.spyOn(editor, 'undo').mockImplementation(() => {
      editor.canUndo = false;
      editor.canRedo = false;
    });
    try {
      render(Toolbar);
      const undo = button(i18n.t('action.undo'));
      undo.focus();
      await fireEvent.click(undo, { detail: 0 });
      expect(canvas).toHaveFocus();
    } finally {
      failUndo.mockRestore();
      canvas.remove();
    }
  });
});
