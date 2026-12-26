import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import { editor } from '../stores/editor.svelte';
import type { AdjustmentValues, AdjustmentVersion } from '../types';
import { downloadProject, exportProject, importProject, loadProjectFile, type ProjectFile, validateProjectFile } from '../utils/project';
import { getErrorMessage, LIMITS } from '../utils/limits';
import { i18n } from '../utils/i18n.svelte';
import { listAutosaves, loadAutosave, saveAutosave } from '../utils/storage';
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

const neutralAdjustments: AdjustmentValues = {
  brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0,
  vibrance: 0, exposure: 0, highlights: 0, shadows: 0,
};

function stubProjectImages() {
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(pngFixture);
  vi.stubGlobal('Image', class {
    onload?: () => void;
    set src(_url: string) { queueMicrotask(() => this.onload?.()); }
  });
}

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

describe('partial project cleanup', () => {
  it('releases pending layers and masks if the last mask fails without clearing the open document', async () => {
    editor.newCanvas(12, 12);
    editor.addBlankLayer();
    const active = editor.activeLayer!;
    const project = validateProjectFile(validProject());
    const first = project.layers[0];
    first.maskDataUrl = first.dataUrl;
    const broken = first.dataUrl + 'AAAA';
    project.layers.push({ ...first, id: 'layer-2', maskDataUrl: broken });

    vi.stubGlobal('Image', class {
      onload?: () => void;
      onerror?: () => void;
      set src(url: string) { queueMicrotask(() => url === broken ? this.onerror?.() : this.onload?.()); }
    });
    const canvases: HTMLCanvasElement[] = [];
    const getContext = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.width === 10 && this.height === 10) canvases.push(this);
      return getContext.call(this, '2d');
    });
    await expect(editor.restoreAutosave(project)).rejects.toThrow('Project contains an invalid layer image.');
    expect(canvases).toHaveLength(4);
    for (const canvas of canvases) expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(editor.activeLayer).toBe(active);
    expect(active.canvas.width).toBe(12);
    expect(editor.isDirty).toBe(true);
  });
});

describe('project downloads', () => {
  function captureDownload() {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:project');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    return { click, createObjectURL, revokeObjectURL };
  }

  it.each([1, 2, 3])('writes identical version %i JSON without stringifying the large layer or mask', async version => {
    const project = validateProjectFile(validProject());
    project.version = version;
    const layer = project.layers[0];
    layer.name = 'Färg "夜" 🎨\n\\';
    layer.dataUrl += 'A+/B'.repeat(70000) + 'AA==';
    layer.maskDataUrl = pngDataUrl(10, 10) + 'M'.repeat(300000);
    layer.maskEnabled = true;
    project.layers.push({
      ...layer, id: 'layer-2', dataUrl: pngDataUrl(10, 10), maskDataUrl: null, maskEnabled: false,
      isAdjustment: true, adjustmentValues: { ...neutralAdjustments, brightness: 12 },
      adjustmentVersion: version === 1 ? undefined : 2, clipped: version === 3 ? true : undefined,
    });
    const expected = JSON.stringify(project);
    const { createObjectURL } = captureDownload();
    const stringify = vi.spyOn(JSON, 'stringify');
    downloadProject(project);
    const copiedImage = stringify.mock.calls.some(([value]) => value === project || value === project.layers ||
      value === layer || value === layer.dataUrl || value === layer.maskDataUrl);
    stringify.mockRestore();
    expect(copiedImage).toBe(false);
    const blob = createObjectURL.mock.calls[0][0];
    expect(blob.type).toBe('application/json');
    expect(blob.size).toBe(new TextEncoder().encode(expected).byteLength);
    expect(await blob.text()).toBe(expected);
  });

  it('reuses one byte buffer for the paint and mask, including their short last chunks', async () => {
    const project = validateProjectFile(validProject());
    const layer = project.layers[0];
    const size = 48 * 1024;
    const prefix = layer.dataUrl;
    layer.dataUrl = prefix + 'A'.repeat(6 * size);
    layer.maskDataUrl = prefix + 'B'.repeat(6 * size + 4);
    const { createObjectURL } = captureDownload();
    const encode = vi.spyOn(TextEncoder.prototype, 'encodeInto');
    downloadProject(project);
    const calls = encode.mock.calls;
    encode.mockRestore();
    const chunks = new Array(6).fill(size);
    expect(calls.map(([slice]) => slice.length)).toEqual([...chunks, prefix.length, ...chunks, prefix.length + 4]);
    expect(new Set(calls.map(([, buffer]) => buffer)).size).toBe(1);
    expect(await createObjectURL.mock.calls[0][0].text()).toBe(JSON.stringify(project));
  });

  it('only splits PNGs at the 256 KiB threshold, even with a smaller buffer', async () => {
    const project = validateProjectFile(validProject());
    const layer = project.layers[0];
    const padding = 256 * 1024 - layer.dataUrl.length;
    layer.maskDataUrl = layer.dataUrl + 'B'.repeat(padding - 4);
    layer.dataUrl += 'A'.repeat(padding);
    const { createObjectURL } = captureDownload();
    const encode = vi.spyOn(TextEncoder.prototype, 'encodeInto');
    downloadProject(project);
    const calls = encode.mock.calls;
    encode.mockRestore();
    expect(calls.map(([slice]) => slice).join('')).toBe(layer.dataUrl);
    expect(await createObjectURL.mock.calls[0][0].text()).toBe(JSON.stringify(project));
  });

  it.each(['missing', 'incomplete'])('keeps the original slice when encodeInto is %s', async mode => {
    const project = validateProjectFile(validProject());
    project.layers[0].dataUrl += 'A'.repeat(300000);
    const { createObjectURL } = captureDownload();
    if (mode === 'missing') vi.stubGlobal('TextEncoder', class {});
    else vi.spyOn(TextEncoder.prototype, 'encodeInto').mockReturnValueOnce({ read: 1, written: 1 });
    downloadProject(project);
    expect(await createObjectURL.mock.calls[0][0].text()).toBe(JSON.stringify(project));
  });

  it('rejects oversized image and mask data before constructing a Blob', () => {
    const project = validateProjectFile(validProject());
    const half = 'A'.repeat(LIMITS.maxProjectFileBytes / 2);
    project.layers[0].dataUrl = half;
    project.layers[0].maskDataUrl = half + 'A';
    const blob = vi.fn();
    vi.stubGlobal('Blob', blob);
    expect(() => downloadProject(project)).toThrow('Project file is too large.');
    expect(blob).not.toHaveBeenCalled();
  });

  it('releases the project URL if a download cannot start', () => {
    const { click, revokeObjectURL } = captureDownload();
    click.mockImplementation(() => { throw new Error('Download failed'); });
    expect(() => downloadProject(validateProjectFile(validProject()))).toThrow('Download failed');
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:project');
  });

  it('escapes noncanonical image strings even past the first chunk', async () => {
    const project = validateProjectFile(validProject());
    project.layers[0].dataUrl += 'A'.repeat(300000) + '"\n\\';
    const { createObjectURL } = captureDownload();
    downloadProject(project);
    expect(await createObjectURL.mock.calls[0][0].text()).toBe(JSON.stringify(project));
  });

  it.each([false, true])('enforces the exact byte limit with a localized error (large mask: %s)', largeMask => {
    const project = validateProjectFile(validProject());
    if (largeMask) project.layers[0].maskDataUrl = pngDataUrl(10, 10) + 'M'.repeat(300000);
    const { click, createObjectURL, revokeObjectURL } = captureDownload();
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

describe('project adjustment versions', () => {
  it('imports only affected legacy adjustments as algorithm v1 and keeps the file compatible on resave', async () => {
    stubProjectImages();
    const project = validProject();
    const [base] = project.layers;
    const layers = [{ highlights: 12 }, { shadows: -25 }, { vibrance: 30 }, { brightness: 15 }, {}].map((values, i) => ({
      ...base, id: `adjustment-${i}`, width: 2, height: 2, dataUrl: pngFixture,
      isAdjustment: true, adjustmentValues: { ...neutralAdjustments, ...values },
    }));
    const data = { ...project, activeLayerId: layers[0].id, canvasWidth: 2, canvasHeight: 2, layers };
    const validated = await loadProjectFile(new File([JSON.stringify(data)], 'legacy.json'));
    expect(validated.layers.every((layer) => !('adjustmentVersion' in layer))).toBe(true);
    expect(validateProjectFile(structuredClone(validated))).toEqual(validated);

    const imported = await importProject(validated);
    expect(imported.layers.map((layer) => layer.adjustmentVersion)).toEqual([1, 1, 1, 2, 2]);
    expect(imported.layers.map((layer) => layer.adjustmentValues)).toEqual(layers.map((layer) => layer.adjustmentValues));
    const saved = await exportProject(imported.layers, 2, 2, imported.activeLayerId);
    expect(saved.version).toBe(1);
    expect(saved.layers.every((layer) => !('adjustmentVersion' in layer))).toBe(true);
    expect(saved.layers.every((layer) => !('clipped' in layer))).toBe(true);
    expect((await importProject(saved)).layers.map((layer) => layer.adjustmentVersion)).toEqual([1, 1, 1, 2, 2]);
  });

  it.each(['highlights', 'shadows', 'vibrance'] as const)('round-trips a mixed v2 project with a hidden %s adjustment', async (control) => {
    stubProjectImages();
    const makeAdjustment = (adjustmentVersion: AdjustmentVersion, values: Partial<AdjustmentValues>) => {
      const layer = createLayer(2, 2);
      layer.isAdjustment = true;
      layer.adjustmentValues = { ...neutralAdjustments, ...values };
      layer.adjustmentVersion = adjustmentVersion;
      return layer;
    };
    const raster = createLayer(2, 2);
    raster.clipped = false;
    const legacy = makeAdjustment(1, { highlights: 15 });
    const modern = makeAdjustment(2, { [control]: 25 });
    const neutral = makeAdjustment(2, { brightness: -15 });
    const legacyNeutral = makeAdjustment(1, { contrast: 10 });
    modern.visible = false;

    const saved = await exportProject([raster, legacy, modern, neutral, legacyNeutral], 2, 2, raster.id);
    expect(saved.version).toBe(2);
    expect(saved.layers[0]).not.toHaveProperty('adjustmentVersion');
    expect(saved.layers.every((layer) => !('clipped' in layer))).toBe(true);
    expect(saved.layers.map((layer) => layer.adjustmentVersion)).toEqual([undefined, 1, 2, 2, 1]);
    const validated = await loadProjectFile(new File([JSON.stringify(saved)], 'mixed.json'));
    expect(validateProjectFile(structuredClone(validated))).toEqual(validated);
    const imported = await importProject(validated);
    expect(imported.layers.map((layer) => layer.adjustmentVersion)).toEqual([2, 1, 2, 2, 1]);
    expect(imported.layers[2]).toMatchObject({ visible: false, adjustmentValues: { [control]: 25 } });
  });

  it.each([
    [1, false, { adjustmentVersion: 1 }],
    [1, true, { adjustmentVersion: 2 }],
    [1, true, { adjustmentVersion: undefined }],
    [2, false, { adjustmentVersion: 2 }],
    [2, true, {}],
    [2, true, { adjustmentVersion: null }],
    [2, true, { adjustmentVersion: '2' }],
    [2, true, { adjustmentVersion: 3 }],
    [3, false, { adjustmentVersion: 2 }],
    [3, true, {}],
    [3, true, { adjustmentVersion: 3 }],
  ] as const)('rejects invalid algorithm data in v%i (adjustment=%s, data=%j)', (version, isAdjustment, fields) => {
    const project = validProject();
    const [base] = project.layers;
    expect(() => validateProjectFile({ ...project, version, layers: [{ ...base, isAdjustment, ...fields }] }))
      .toThrow('Layer "Layer 1" adjustment version is invalid.');
  });

  it.each([0, 4, '2', '3', undefined])('rejects unsupported project version %j', (version) => {
    expect(() => validateProjectFile({ ...validProject(), version })).toThrow('Unsupported project version. Expected version 1, 2, or 3.');
  });
});

describe('project clipping', () => {
  it('round-trips an editable v3 clipping stack through a project file and IndexedDB recovery', async () => {
    stubProjectImages();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const base = createLayer(2, 2, 'Base', -1, 2);
    const first = createLayer(2, 2, 'First clip', 1, -2);
    const second = createLayer(2, 2, 'Second clip');
    const adjustment = createLayer(2, 2, 'Original highlights');
    const updated = createLayer(2, 2, 'Updated highlights');
    base.clippingPassThrough = true;
    first.clipped = true;
    second.clipped = true;
    second.visible = false;
    adjustment.isAdjustment = true;
    adjustment.adjustmentVersion = 1;
    adjustment.adjustmentValues = { ...neutralAdjustments, highlights: 20 };
    updated.isAdjustment = true;
    updated.adjustmentVersion = 2;
    updated.adjustmentValues = { ...neutralAdjustments, highlights: -25 };

    const saved = await exportProject([base, first, second, adjustment, updated], 2, 2, first.id);
    expect(saved.version).toBe(3);
    expect(saved.layers.map((layer) => layer.clipped)).toEqual([undefined, true, true, undefined, undefined]);
    expect(saved.layers.map((layer) => layer.adjustmentVersion)).toEqual([undefined, undefined, undefined, 1, 2]);
    const fromFile = await loadProjectFile(new File([JSON.stringify(saved)], 'clipping.json'));

    const key = 'autosave:clipping';
    expect(await saveAutosave(saved, key)).toBe(true);
    expect(await listAutosaves()).toEqual([{ key, savedAt: saved.savedAt, canvasWidth: 2, canvasHeight: 2, layerCount: 5 }]);
    const recovered = await loadAutosave(key, saved.savedAt);
    expect(recovered).toEqual(fromFile);

    const reopened = await importProject(fromFile);
    expect(reopened.activeLayerId).toBe(first.id);
    expect(reopened.layers.map((layer) => layer.clipped)).toEqual([undefined, true, true, undefined, undefined]);
    expect(reopened.layers[0]).toMatchObject({ x: -1, y: 2, clippingPassThrough: true });
    expect(reopened.layers[1]).toMatchObject({ x: 1, y: -2 });
    expect(reopened.layers[2].visible).toBe(false);
    expect(reopened.layers[3]).toMatchObject({ adjustmentVersion: 1, adjustmentValues: { highlights: 20 } });
    expect(reopened.layers[4]).toMatchObject({ adjustmentVersion: 2, adjustmentValues: { highlights: -25 } });
    expect((await exportProject(reopened.layers, 2, 2, first.id)).layers).toEqual(saved.layers);
  });

  it.each([1, 2])('ignores extra clipping metadata in legacy v%i files', async (version) => {
    stubProjectImages();
    const project = validProject();
    const layer = { ...project.layers[0], width: 2, height: 2, dataUrl: pngFixture, clipped: true };
    const validated = validateProjectFile({ ...project, version, layers: [layer] });
    expect(validated.layers[0]).not.toHaveProperty('clipped');
    expect((await importProject(validated)).layers[0].clipped).toBeUndefined();
  });

  it.each([null, 'true', 1, {}])('rejects a non-boolean v3 clipping flag %j', (clipped) => {
    const project = validProject();
    const [base] = project.layers;
    const layers = [base, { ...base, id: 'foreground', name: 'Foreground', clipped }];
    expect(() => validateProjectFile({ ...project, version: 3, layers })).toThrow('Layer "Foreground" clipping is invalid.');
  });

  it('only stores pass-through behavior on an actual clipping base', async () => {
    stubProjectImages();
    const base = createLayer(2, 2);
    base.clippingPassThrough = true;
    const paint = createLayer(2, 2);
    paint.blendMode = 'lighter-color';
    const saved = await exportProject([base, paint], 2, 2, paint.id);
    expect(saved.layers[0]).not.toHaveProperty('clippingPassThrough');
    saved.layers[0].clippingPassThrough = true;
    expect(() => validateProjectFile(saved)).toThrow('Project clipping stack is invalid.');
    saved.layers[1].clipped = true;
    expect(validateProjectFile(saved).layers[0].clippingPassThrough).toBe(true);
    saved.layers[1].clippingPassThrough = true;
    expect(() => validateProjectFile(saved)).toThrow('Project clipping stack is invalid.');
  });

  it('requires at least one v3 feature in a v3 project', () => {
    const project = validProject();
    expect(() => validateProjectFile({ ...project, version: 3 })).toThrow('Version 3 projects require clipping, Lighter Color or Darker Color.');
  });

  it.each(['lighter-color', 'darker-color'] as const)('preserves %s without clipping in saves and recovery', async (mode) => {
    stubProjectImages();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const base = createLayer(2, 2, 'Base');
    const paint = createLayer(2, 2, 'Paint');
    paint.blendMode = mode;
    paint.visible = false;
    const saved = await exportProject([base, paint], 2, 2, paint.id);
    expect(saved.version).toBe(3);
    expect(saved.layers[1]).not.toHaveProperty('clipped');
    for (const version of [1, 2]) {
      expect(() => validateProjectFile({ ...saved, version })).toThrow('blend mode is invalid');
    }
    const key = 'autosave:blend';
    expect(await saveAutosave(saved, key)).toBe(true);
    const recovered = await loadAutosave(key, saved.savedAt);
    expect(recovered).toEqual(await loadProjectFile(new File([JSON.stringify(saved)], 'project.json')));
    const reopened = await importProject(recovered!);
    expect(reopened.layers[1]).toMatchObject({ blendMode: mode, visible: false });
    reopened.layers[1].blendMode = 'lighten';
    expect((await exportProject(reopened.layers, 2, 2, paint.id)).version).toBe(1);
  });

  it.each([
    ['no base', null, false],
    ['adjustment base', true, false],
    ['clipped adjustment', false, true],
  ] as const)('rejects a stack with %s on input and output', async (_name, baseAdjustment, clippedAdjustment) => {
    const project = validProject();
    const [template] = project.layers;
    const base = { ...template, isAdjustment: baseAdjustment, ...(baseAdjustment ? { adjustmentVersion: 2 } : {}) };
    const clipped = {
      ...template, id: 'foreground', clipped: true, isAdjustment: clippedAdjustment,
      ...(clippedAdjustment ? { adjustmentVersion: 2 } : {}),
    };
    // Include a raster below an invalid adjustment base to rule out skipping that adjustment.
    const layers = baseAdjustment === null ? [clipped] : [{ ...template, id: 'bottom' }, base, clipped];
    const expected = 'Project clipping stack is invalid.';
    expect(() => validateProjectFile({ ...project, version: 3, activeLayerId: clipped.id, layers })).toThrow(expected);

    const raster = createLayer(2, 2);
    const editorBase = createLayer(2, 2);
    editorBase.isAdjustment = baseAdjustment === true;
    const editorClip = createLayer(2, 2);
    editorClip.clipped = true;
    editorClip.isAdjustment = clippedAdjustment;
    const stack = baseAdjustment === null ? [editorClip] : [raster, editorBase, editorClip];
    await expect(exportProject(stack, 2, 2, editorClip.id)).rejects.toThrow(expected);
  });
});

describe('project encoding failures', () => {
  it.each(['data:,', 'data:image/png;base64,'])('keeps unsaved work when the mask encoder returns %s', async invalid => {
    editor.newCanvas(2, 2);
    editor.addBlankLayer();
    editor.addLayerMask();
    const layer = editor.activeLayer!;
    vi.spyOn(layer.canvas, 'toDataURL').mockReturnValue(pngFixture);
    const encode = vi.spyOn(layer.mask!, 'toDataURL').mockReturnValue(invalid);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    await expect(editor.saveProject()).rejects.toThrow('The browser could not encode this image.');
    expect(click).not.toHaveBeenCalled();
    expect(editor.isDirty).toBe(true);
    await expect(editor.recoverySnapshot()).rejects.toThrow('The browser could not encode this image.');
    encode.mockReturnValue(pngFixture);
    await expect(editor.recoverySnapshot()).resolves.toMatchObject({
      layers: [{ dataUrl: pngFixture, maskDataUrl: pngFixture }],
    });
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

  it.each([1, 2, 3])('rejects v%i adjustment stacks beyond the aggregate render-work limit', (version) => {
    const project = validProject() as ReturnType<typeof validProject> & {
      layers: Array<ReturnType<typeof validProject>['layers'][number] & {
        isAdjustment?: boolean;
        adjustmentValues?: Record<string, number>;
        clipped?: boolean;
      }>;
    };
    project.version = version;
    project.canvasWidth = 4_000;
    project.canvasHeight = 4_000;
    const raster = { ...project.layers[0], width: 2, height: 2, dataUrl: pngFixture };
    project.layers = Array.from({ length: 4 }, (_, index) => ({
      ...raster,
      id: `adjustment-${index}`,
      name: `Adjustment ${index}`,
      isAdjustment: true,
      ...(version >= 2 ? { adjustmentVersion: 2 } : {}),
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
    if (version === 3) project.layers.unshift(raster, { ...raster, id: 'foreground', clipped: true });
    project.activeLayerId = project.layers[0].id;

    expect(() => validateProjectFile(project)).toThrow(/expensive to render/);
  });
});
