import { afterEach, describe, expect, it, vi } from 'vitest';
import { editor } from '../stores/editor.svelte';
import { downloadProject, exportProject, importProject, loadProjectFile, type ProjectFile, validateProjectFile } from '../utils/project';
import { getErrorMessage, LIMITS } from '../utils/limits';
import { i18n } from '../utils/i18n.svelte';
import { clearAutosave, loadAutosave } from '../utils/storage';
import { bytesToDataUrl, RASTER_FIXTURES } from './binary-fixtures';

afterEach(() => {
  i18n.setLocale('en');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pngDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([73, 72, 68, 82], 12);
  writeUint32(bytes, 16, width);
  writeUint32(bytes, 20, height);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:image/png;base64,${btoa(binary)}`;
}

function writeUint32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function validProject() {
  return {
    version: 1,
    canvasWidth: 10,
    canvasHeight: 10,
    activeLayerId: 'layer-1',
    savedAt: Date.now(),
    layers: [
      {
        id: 'layer-1',
        name: 'Layer 1',
        dataUrl: pngDataUrl(10, 10),
        width: 10,
        height: 10,
        x: 0,
        y: 0,
        opacity: 1,
        visible: true,
        blendMode: 'normal',
      },
    ],
  };
}

const pngFixture = bytesToDataUrl(RASTER_FIXTURES[0].bytes, 'image/png');

async function reloadEditorProject(): Promise<ProjectFile> {
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(pngFixture);
  const project = await exportProject(editor.layers, editor.width, editor.height, editor.activeLayerId);
  return loadProjectFile(new File([JSON.stringify(project)], 'round-trip.json'));
}

describe('project layer names', () => {
  it.each([
    ['', 'Layer'],
    ['a'.repeat(120), 'a'.repeat(120)],
    ['a'.repeat(121), 'a'.repeat(120)],
    [`${'a'.repeat(119)}😀`, 'a'.repeat(119)],
  ])('round-trips an editor layer renamed to %j', async (name, expected) => {
    editor.newCanvas(2, 2);
    editor.addBlankLayer();
    editor.renameLayer(editor.activeLayerId!, name);

    expect(editor.activeLayer?.name).toBe(expected);
    await expect(reloadEditorProject()).resolves.toMatchObject({ layers: [{ name: expected }] });
  });

  it('round-trips a duplicate with a copy suffix after a maximum-length name', async () => {
    const name = 'a'.repeat(LIMITS.maxLayerNameLength);
    editor.newCanvas(2, 2);
    editor.addBlankLayer();
    editor.renameLayer(editor.activeLayerId!, name);
    editor.duplicateActiveLayer();

    const copyName = `${name.slice(0, -5)} copy`;
    expect(editor.activeLayer?.name).toBe(copyName);
    const reloaded = await reloadEditorProject();
    expect(reloaded.layers.map((layer) => layer.name)).toEqual([name, copyName]);
    expect(reloaded.activeLayerId).toBe(reloaded.layers[1].id);
  });

  it('loads legacy JSON with long names while preserving other layer data', async () => {
    const project = validProject();
    const originalName = 'a'.repeat(LIMITS.maxLayerNameLength + 1);
    const originalLayer = { ...project.layers[0], name: originalName, width: 2, height: 2, dataUrl: pngFixture };
    project.layers[0] = originalLayer;

    const reloaded = await loadProjectFile(new File([JSON.stringify(project)], 'legacy.json'));

    expect(reloaded.layers[0]).toMatchObject({ ...originalLayer, name: originalName.slice(0, -1) });
  });

  it('rejects a non-string layer name', () => {
    const project = validProject();
    const layer = { ...project.layers[0], name: null };
    expect(() => validateProjectFile({ ...project, layers: [layer] })).toThrow('Layer 1 name is invalid.');
  });
});

describe('project download size', () => {
  it('downloads at the load limit and rejects one byte over with a localized diagnostic', () => {
    const project = validateProjectFile(validProject());
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createObjectURL = vi.fn(() => 'blob:project');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    const size = vi.spyOn(Blob.prototype, 'size', 'get').mockReturnValue(LIMITS.maxProjectFileBytes);

    downloadProject(project);
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:project');

    size.mockReturnValue(LIMITS.maxProjectFileBytes + 1);
    i18n.setLocale('fr');
    const oversizeDownload = vi.fn(() => downloadProject(project));
    expect(oversizeDownload).toThrow('Project file is too large.');
    expect(getErrorMessage(oversizeDownload.mock.results[0].value)).toBe('Le fichier de projet est trop volumineux.');
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
  });
});

describe('autosave recovery', () => {
  it('recovers a legacy empty name and preserves the stored record when a later read fails', async () => {
    const project = validProject();
    const layer = { ...project.layers[0], name: '', width: 2, height: 2, dataUrl: pngFixture };
    project.layers[0] = layer;
    let storedProject: unknown = project;
    let readFails = false;
    const deleteRecord = vi.fn(() => { storedProject = undefined; });
    const transaction = vi.fn(() => {
      const tx = {
        oncomplete: undefined as (() => void) | undefined,
        objectStore: () => ({
          get: () => {
            const request = {
              result: storedProject,
              error: new Error('IndexedDB read failed'),
              onsuccess: undefined as (() => void) | undefined,
              onerror: undefined as (() => void) | undefined,
            };
            queueMicrotask(() => (readFails ? request.onerror : request.onsuccess)?.());
            return request;
          },
          delete: () => {
            deleteRecord();
            queueMicrotask(() => tx.oncomplete?.());
          },
        }),
      };
      return tx;
    });
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request = {
          result: { transaction },
          onsuccess: undefined as (() => void) | undefined,
        };
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    });

    await expect(loadAutosave()).resolves.toMatchObject({ layers: [{ name: 'Layer' }] });
    expect(layer.name).toBe('');

    layer.dataUrl = 'https://example.com/image.png';
    await expect(loadAutosave()).resolves.toBeNull();
    readFails = true;
    await expect(loadAutosave()).resolves.toBeNull();
    expect(deleteRecord).not.toHaveBeenCalled();
    expect(storedProject).toBe(project);

    await clearAutosave();
    expect(deleteRecord).toHaveBeenCalledOnce();
    expect(storedProject).toBeUndefined();
  });
});

describe('project validation', () => {
  it('accepts an embedded PNG project layer', () => {
    const project = validateProjectFile(validProject());
    expect(project.layers).toHaveLength(1);
    expect(project.layers[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('loads a project JSON file containing a complete PNG fixture', async () => {
    const project = validProject();
    project.canvasWidth = 2;
    project.canvasHeight = 2;
    project.layers[0].width = 2;
    project.layers[0].height = 2;
    project.layers[0].dataUrl = pngFixture;
    const file = new File([JSON.stringify(project)], 'fixture.900image.json', { type: 'application/json' });

    await expect(loadProjectFile(file)).resolves.toMatchObject({ canvasWidth: 2, canvasHeight: 2 });
  });

  it('rejects external project layer URLs', () => {
    const project = validProject();
    project.layers[0].dataUrl = 'https://example.com/tracker.png';
    expect(() => validateProjectFile(project)).toThrow(/embedded PNG/);
  });

  it('rejects external project layer URLs before constructing an image', async () => {
    const project = validProject();
    project.layers[0].dataUrl = 'https://example.com/tracker.png';
    const imageConstructor = vi.fn();
    vi.stubGlobal('Image', imageConstructor);

    await expect(importProject(project as unknown as ProjectFile)).rejects.toThrow(/embedded PNG/);
    expect(imageConstructor).not.toHaveBeenCalled();
  });

  it('rejects embedded images whose dimensions do not match metadata', () => {
    const project = validProject();
    project.layers[0].dataUrl = pngDataUrl(20, 10);
    expect(() => validateProjectFile(project)).toThrow(/dimensions/);
  });

  it('rejects projects beyond the canvas pixel limit', () => {
    const project = validProject();
    project.canvasWidth = LIMITS.maxCanvasDimension;
    project.canvasHeight = LIMITS.maxCanvasDimension;
    project.layers[0].width = LIMITS.maxCanvasDimension;
    project.layers[0].height = LIMITS.maxCanvasDimension;
    project.layers[0].dataUrl = pngDataUrl(LIMITS.maxCanvasDimension, LIMITS.maxCanvasDimension);
    expect(() => validateProjectFile(project)).toThrow(/too large/);
  });

  it('rejects projects beyond the aggregate decoded-memory limit', () => {
    const project = validProject() as ReturnType<typeof validProject> & {
      layers: Array<ReturnType<typeof validProject>['layers'][number] & {
        maskDataUrl?: string | null;
      }>;
    };
    project.canvasWidth = 4_000;
    project.canvasHeight = 4_000;
    project.layers = Array.from({ length: 5 }, (_, index) => ({
      ...project.layers[0],
      id: `layer-${index}`,
      name: `Layer ${index}`,
      width: 4_000,
      height: 4_000,
      dataUrl: pngDataUrl(4_000, 4_000),
    }));
    project.activeLayerId = project.layers[0].id;

    expect(() => validateProjectFile(project)).toThrow(/decoded image memory/);
  });

  it('accepts a project at the aggregate decoded-memory boundary', () => {
    const project = validProject();
    project.canvasWidth = 4_000;
    project.canvasHeight = 4_000;
    project.layers = Array.from({ length: 4 }, (_, index) => ({
      ...project.layers[0],
      id: `layer-${index}`,
      name: `Layer ${index}`,
      width: 4_000,
      height: 4_000,
      dataUrl: pngDataUrl(4_000, 4_000),
    }));
    project.activeLayerId = project.layers[0].id;

    expect(validateProjectFile(project).layers).toHaveLength(4);
  });

  it('includes masks in the aggregate decoded-memory budget', () => {
    const project = validProject() as ReturnType<typeof validProject> & {
      layers: Array<ReturnType<typeof validProject>['layers'][number] & {
        maskDataUrl?: string | null;
      }>;
    };
    project.canvasWidth = 4_000;
    project.canvasHeight = 4_000;
    project.layers = Array.from({ length: 3 }, (_, index) => ({
      ...project.layers[0],
      id: `layer-${index}`,
      name: `Layer ${index}`,
      width: 4_000,
      height: 4_000,
      dataUrl: pngDataUrl(4_000, 4_000),
      maskDataUrl: index > 0 ? pngDataUrl(4_000, 4_000) : null,
    }));
    project.activeLayerId = project.layers[0].id;

    expect(() => validateProjectFile(project)).toThrow(/decoded image memory/);
  });

  it('rejects adjustment stacks beyond the aggregate render-work limit', () => {
    const project = validProject() as ReturnType<typeof validProject> & {
      layers: Array<ReturnType<typeof validProject>['layers'][number] & {
        isAdjustment?: boolean;
        adjustmentValues?: Record<string, number>;
      }>;
    };
    project.canvasWidth = 4_000;
    project.canvasHeight = 4_000;
    project.layers = Array.from({ length: 4 }, (_, index) => ({
      ...project.layers[0],
      id: `adjustment-${index}`,
      name: `Adjustment ${index}`,
      width: 4_000,
      height: 4_000,
      dataUrl: pngDataUrl(4_000, 4_000),
      isAdjustment: true,
      adjustmentValues: {
        brightness: 1,
        contrast: 0,
        saturation: 0,
        hue: 0,
        temperature: 0,
        vibrance: 0,
        exposure: 0,
        highlights: 0,
        shadows: 0,
      },
    }));
    project.activeLayerId = project.layers[0].id;

    expect(() => validateProjectFile(project)).toThrow(/expensive to render/);
  });
});
