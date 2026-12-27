import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { addMask, createLayer } from '../canvas/layer';
import AdjustmentsPanel from '../components/AdjustmentsPanel.svelte';
import CanvasArea from '../components/CanvasArea.svelte';
import { editor } from '../stores/editor.svelte';
import * as project from '../utils/project';
import { startProjectSave } from '../utils/project-save';
import * as image from '../utils/image';

vi.mock('../utils/project-save', () => ({ startProjectSave: vi.fn() }));

vi.mock('../utils/project', async (original) => ({
  ...await original<typeof import('../utils/project')>(),
  exportProject: vi.fn(async () => ({ version: 1, canvasWidth: 10, canvasHeight: 10, activeLayerId: null, layers: [], savedAt: 0 })),
  downloadProject: vi.fn(),
  downloadProjectBlob: vi.fn(),
  loadProjectFile: vi.fn(async () => ({ version: 1, canvasWidth: 10, canvasHeight: 10, activeLayerId: null, layers: [], savedAt: 0 })),
  importProject: vi.fn(async () => ({ layers: [], width: 10, height: 10, activeLayerId: null })),
}));
vi.mock('../utils/image', async (original) => ({
  ...await original<typeof import('../utils/image')>(),
  loadImageFromFile: vi.fn(),
}));

function pointer(canvas: HTMLCanvasElement, type: string, id: number, x: number, y: number) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, button: 0, pressure: 0.5, altKey: false, shiftKey: false });
  canvas.dispatchEvent(event);
}

describe('document dirty state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editor.newCanvas(10, 10);
  });

  it('starts blank clean and marks content edits, undo and redo', () => {
    expect(editor.isDirty).toBe(false);
    const document = editor.documentVersion;
    const change = editor.changeVersion;
    editor.addBlankLayer();
    expect(editor.isDirty).toBe(true);
    expect(editor.changeVersion).toBeGreaterThan(change);
    expect(editor.documentVersion).toBe(document);
    const afterEdit = editor.changeVersion;
    editor.undo();
    expect(editor.changeVersion).toBeGreaterThan(afterEdit);
    expect(editor.isDirty).toBe(true);
    editor.redo();
    expect(editor.isDirty).toBe(true);
  });

  it('does not dirty view settings or no-op metadata edits', () => {
    editor.addBlankLayer();
    return editor.saveProject().then(() => {
      const version = editor.changeVersion;
      editor.zoomIn();
      editor.setTool('brush');
      editor.setLayerOpacity(editor.activeLayerId!, 1);
      expect(editor.changeVersion).toBe(version);
      expect(editor.isDirty).toBe(false);
    });
  });

  it('finishes an opacity preview when switching layers', async () => {
    editor.addBlankLayer();
    const first = editor.activeLayer!;
    editor.addBlankLayer();
    const second = editor.activeLayer!;
    await editor.saveProject();
    editor.previewLayerOpacity(second.id, 0.3);
    expect(editor.isDocumentEditPending).toBe(true);
    editor.setActiveLayer(first.id);
    expect(editor.isDocumentEditPending).toBe(false);
    expect(editor.isDirty).toBe(true);
    expect(second.opacity).toBe(0.3);
  });

  it('finishes a live adjustment when switching tools', async () => {
    editor.addBlankLayer();
    await editor.saveProject();
    editor.applyAdjustmentsLive({ brightness: 20, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 });
    expect(editor.isDocumentEditPending).toBe(true);
    editor.setTool(editor.tool === 'brush' ? 'move' : 'brush');
    expect(editor.isDocumentEditPending).toBe(false);
    expect(editor.isDirty).toBe(true);
  });

  it('flushes a scheduled adjustment before changing layers and resets controls', async () => {
    editor.addBlankLayer();
    const first = editor.activeLayer!;
    editor.addBlankLayer();
    const second = editor.activeLayer!;
    await editor.saveProject();
    const callbacks: FrameRequestCallback[] = [];
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => { callbacks.push(cb); return callbacks.length; });
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
    try {
      const { container, unmount } = render(AdjustmentsPanel);
      const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
      await fireEvent.input(slider, { target: { value: '30' } });
      expect(editor.isDocumentEditPending).toBe(true);
      const firstWrites = vi.spyOn(first.ctx, 'putImageData');
      editor.setActiveLayer(first.id);
      callbacks.forEach((cb) => cb(0));
      await tick();
      expect(firstWrites).not.toHaveBeenCalled();
      expect(editor.isDirty).toBe(true);
      expect(editor.isDocumentEditPending).toBe(false);
      expect(slider.value).toBe('0');
      expect(second.revision).toBeGreaterThan(0);
      unmount();
    } finally { raf.mockRestore(); cancel.mockRestore(); }
  });

  it('flushes a scheduled adjustment before changing tools and resets controls', async () => {
    editor.addBlankLayer();
    await editor.saveProject();
    const { container, unmount } = render(AdjustmentsPanel);
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
    await fireEvent.input(slider, { target: { value: '25' } });
    editor.setTool(editor.tool === 'brush' ? 'move' : 'brush');
    await tick();
    expect(editor.isDirty).toBe(true);
    expect(editor.isDocumentEditPending).toBe(false);
    expect(slider.value).toBe('0');
    unmount();
  });

  it('finishes an adjustment before adding a layer', async () => {
    editor.addBlankLayer();
    const layer = editor.activeLayer!;
    await editor.saveProject();
    editor.applyAdjustmentsLive({ brightness: 20, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 });
    editor.addBlankLayer();
    expect(editor.activeLayer).not.toBe(layer);
    expect(editor.isDocumentEditPending).toBe(false);
    expect(editor.isDirty).toBe(true);
  });

  it('clears only after successful save of the unchanged document', async () => {
    editor.addBlankLayer();
    vi.mocked(project.downloadProject).mockImplementationOnce(() => { throw new Error('download failed'); });
    await expect(editor.saveProject()).rejects.toThrow('download failed');
    expect(editor.isDirty).toBe(true);
    await editor.saveProject();
    expect(editor.isDirty).toBe(false);
  });

  it('keeps the document dirty until a paced download succeeds', async () => {
    editor.addBlankLayer();
    let fail!: (error: Error) => void;
    vi.mocked(project.downloadProject).mockReturnValueOnce(new Promise<void>((_, reject) => { fail = reject; }));
    const saving = editor.saveProject();
    await Promise.resolve();
    expect(editor.isDirty).toBe(true);
    fail(new Error('Download refused'));
    await expect(saving).rejects.toThrow('Download refused');
    expect(editor.isDirty).toBe(true);
    await editor.saveProject();
    expect(editor.isDirty).toBe(false);
  });

  it('keeps later edits dirty while a save is in flight', async () => {
    editor.addBlankLayer();
    let resolve!: (value: Awaited<ReturnType<typeof project.exportProject>>) => void;
    vi.mocked(project.exportProject).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const saving = editor.saveProject();
    editor.renameLayer(editor.activeLayerId!, 'Later');
    resolve({ version: 1, canvasWidth: 10, canvasHeight: 10, activeLayerId: null, layers: [], savedAt: 0 });
    await saving;
    expect(editor.isDirty).toBe(true);
  });

  it('downloads the click-time worker snapshot without clearing later edits', async () => {
    editor.addBlankLayer();
    const blob = new Blob(['{}'], { type: 'application/json' });
    vi.mocked(startProjectSave).mockReturnValueOnce(Promise.resolve({ version: 3, blob }));
    const saving = editor.saveProject();
    editor.renameLayer(editor.activeLayerId!, 'Later');
    await expect(saving).resolves.toBe(3);
    expect(project.downloadProjectBlob).toHaveBeenCalledWith(blob);
    expect(project.exportProject).not.toHaveBeenCalled();
    expect(editor.isDirty).toBe(true);
  });

  it('only retries a failed worker against the same unchanged document', async () => {
    editor.addBlankLayer();
    vi.mocked(startProjectSave).mockReturnValueOnce(Promise.resolve(null));
    const saving = editor.saveProject();
    editor.renameLayer(editor.activeLayerId!, 'Later');
    await expect(saving).rejects.toThrow();
    expect(project.exportProject).not.toHaveBeenCalled();
    expect(project.downloadProjectBlob).not.toHaveBeenCalled();
    expect(editor.isDirty).toBe(true);

    vi.mocked(startProjectSave).mockReturnValueOnce(Promise.resolve(null));
    await editor.saveProject();
    expect(project.downloadProject).toHaveBeenCalledOnce();
    expect(editor.isDirty).toBe(false);
  });

  it('preserves the active layer at click time if only the selection changed before fallback', async () => {
    editor.addBlankLayer();
    const previous = editor.activeLayerId;
    editor.addBlankLayer();
    const selected = editor.activeLayerId;
    vi.mocked(startProjectSave).mockReturnValueOnce(Promise.resolve(null));
    const saving = editor.saveProject();
    editor.setActiveLayer(previous!);
    await saving;
    expect(editor.activeLayerId).toBe(previous);
    expect(project.exportProject).toHaveBeenCalledWith(editor.layers, editor.width, editor.height, selected);
  });

  it('does not retry or clear changes on a worker download error', async () => {
    editor.addBlankLayer();
    const blob = new Blob(['{}'], { type: 'application/json' });
    vi.mocked(startProjectSave).mockReturnValueOnce(Promise.resolve({ version: 2, blob }));
    vi.mocked(project.downloadProjectBlob).mockImplementationOnce(() => { throw new Error('download failed'); });
    await expect(editor.saveProject()).rejects.toThrow('download failed');
    expect(project.exportProject).not.toHaveBeenCalled();
    expect(editor.isDirty).toBe(true);
  });

  it('loads clean, restores dirty, and rejects stale replacements', async () => {
    const file = new File(['{}'], 'project.json');
    editor.addBlankLayer();
    const oldDocument = editor.documentVersion;
    await editor.loadProject(file);
    expect(editor.isDirty).toBe(false);
    expect(editor.documentVersion).toBeGreaterThan(oldDocument);
    const data = await project.loadProjectFile(file);
    await editor.restoreAutosave(data);
    expect(editor.isDirty).toBe(true);
    let resolve!: (value: Awaited<ReturnType<typeof project.importProject>>) => void;
    vi.mocked(project.importProject).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const loading = editor.loadProject(file);
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    editor.newCanvas(12, 12);
    const stale = createLayer(10, 10);
    addMask(stale);
    resolve({ layers: [stale], width: 10, height: 10, activeLayerId: stale.id });
    await expect(loading).rejects.toThrow();
    expect([stale.canvas.width, stale.canvas.height, stale.mask!.width, stale.mask!.height]).toEqual([0, 0, 0, 0]);
    expect(editor.width).toBe(12);
    expect(editor.isDirty).toBe(false);
  });

  it('skips decoding when a file read has already become stale', async () => {
    const loading = editor.loadProject(new File(['{}'], 'project.json'));
    editor.addBlankLayer();
    await expect(loading).rejects.toThrow();
    expect(project.importProject).not.toHaveBeenCalled();
    expect(editor.activeLayer?.canvas.width).toBe(10);
  });

  it('rejects a stale image import', async () => {
    let resolve!: (value: HTMLImageElement) => void;
    vi.mocked(image.loadImageFromFile).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const loading = editor.addImageLayer(new File(['x'], 'image.png'));
    editor.newCanvas(12, 12);
    resolve({ width: 1, height: 1 } as HTMLImageElement);
    await expect(loading).rejects.toThrow();
    expect(editor.width).toBe(12);
  });

  it('restores clean state after a cancelled touch stroke', async () => {
    editor.addBlankLayer();
    await editor.saveProject();
    editor.setTool('brush');
    const { container } = render(CanvasArea);
    const canvas = container.querySelector('canvas')!;
    canvas.setPointerCapture = vi.fn();
    const version = editor.changeVersion;
    pointer(canvas, 'pointerdown', 1, 1, 1);
    pointer(canvas, 'pointermove', 1, 10, 10);
    expect(editor.isDocumentEditPending).toBe(true);
    expect(editor.isDirty).toBe(true);
    pointer(canvas, 'pointercancel', 1, 10, 10);
    expect(editor.isDocumentEditPending).toBe(false);
    expect(editor.isDirty).toBe(false);
    expect(editor.changeVersion).toBeGreaterThan(version);
  });
});
