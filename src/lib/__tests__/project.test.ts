import { afterEach, describe, expect, it, vi } from 'vitest';
import { importProject, loadProjectFile, type ProjectFile, validateProjectFile } from '../utils/project';
import { LIMITS } from '../utils/limits';
import { bytesToDataUrl, RASTER_FIXTURES } from './binary-fixtures';

afterEach(() => {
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
    project.layers[0].dataUrl = bytesToDataUrl(RASTER_FIXTURES[0].bytes, 'image/png');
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
