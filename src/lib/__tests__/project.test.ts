import { describe, expect, it } from 'vitest';
import { validateProjectFile } from '../utils/project';
import { LIMITS } from '../utils/limits';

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

  it('rejects external project layer URLs', () => {
    const project = validProject();
    project.layers[0].dataUrl = 'https://example.com/tracker.png';
    expect(() => validateProjectFile(project)).toThrow(/embedded PNG/);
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
});
