import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const psdMimeType = 'image/vnd.adobe.photoshop';
// Scale each point of the same reference artwork into a rectangular block.
// The large case exercises 15.96 MP while keeping all mask boundaries integral.
const large = process.argv.includes('--large');
const singleSession = process.argv.includes('--single-session');
assert(!large || !singleSession, '--single-session applies only to the full sequence of small PSD fixtures');
const sx = large ? 200 : 1;
const sy = large ? 285 : 1;
const dimensions = { width: 20 * sx, height: 14 * sy };
const baseColor = [192, 128, 64];
const multiplyColor = [128, 64, 255];
const multiplyOpacity = (128 / 255) * (192 / 255) * (204 / 255);

function imageData(width, height, colorAt) {
  const stride = width * sx * 4;
  const data = new Uint8ClampedArray(stride * height * sy);
  for (let y = 0; y < height; y++) {
    const row = y * sy * stride;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = colorAt(x, y);
      const rgba = [r, g, b, a];
      for (let dx = 0; dx < sx; dx++) data.set(rgba, row + (x * sx + dx) * 4);
    }
    for (let dy = 1; dy < sy; dy++) data.copyWithin(row + dy * stride, row, row + stride);
  }
  return { width: width * sx, height: height * sy, data };
}

function solid(width, height, color) {
  return imageData(width, height, () => color);
}

function readFixturePixels(buffer, options) {
  initializeCanvas(() => { throw new Error('Expected only pixel data for the PSD fixture'); }, (width, height) => ({
    width, height, data: new Uint8ClampedArray(width * height * 4),
  }));
  return readPsd(buffer, { ...options, useImageData: true });
}

function fixture() {
  const multiply = {
    name: 'Masked tint', left: 4 * sx, top: 3 * sy, blendMode: 'multiply', opacity: 204 / 255,
    imageData: solid(8, 6, multiplyColor),
    mask: {
      left: 6 * sx, top: 4 * sy, defaultColor: 255, positionRelativeToLayer: false,
      imageData: imageData(4, 4, x => Array(3).fill([0, 128, 255, 255][x])),
    },
  };
  const relative = {
    name: 'Relative mask', left: -2 * sx, top: 10 * sy, imageData: solid(6, 4, [0, 96, 224]),
    mask: {
      left: -sx, top: -sy, positionRelativeToLayer: true, defaultColor: 0,
      imageData: solid(5, 4, [255, 255, 255]),
    },
  };
  const disabled = {
    name: 'Disabled mask', left: 14 * sx, top: 10 * sy, imageData: solid(3, 2, [48, 180, 96]),
    mask: {
      left: 14 * sx, top: 10 * sy, defaultColor: 0, disabled: true, imageData: solid(3, 2, [0, 0, 0]),
    },
  };
  const realMaskOnly = {
    name: 'Real raster mask', left: 17 * sx, top: 10 * sy, imageData: solid(3, 3, [240, 40, 120]),
    realMask: {
      left: 18 * sx, top: 11 * sy, defaultColor: 0, imageData: solid(2, 1, [255, 255, 255]),
    },
  };
  return writePsdBuffer({
    ...dimensions,
    children: [
      { name: 'Base', imageData: solid(20, 14, baseColor) },
      {
        name: 'Outer', opacity: 128 / 255, blendMode: 'pass through',
        children: [{ name: 'Inner', opacity: 192 / 255, blendMode: 'pass through', children: [multiply] }],
      },
      relative,
      disabled,
      realMaskOnly,
      {
        name: 'Hidden', hidden: true, blendMode: 'pass through',
        children: [{ name: 'Nested', children: [
          { name: 'Marker', imageData: solid(20, 14, [0, 255, 0]) },
        ] }],
      },
    ],
  });
}

// These small fixtures define the expected appearance independently of the
// importer's own compositing or the PSD's optional saved composite.
function clippingFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Clipping background', imageData: solid(12, 10, [20, 40, 100]) },
    { name: 'Offset base', left: 2, top: 2, imageData: imageData(6, 4,
      x => [180, 30, 30, x === 0 ? 0 : 255]),
      mask: { left: 2, top: 2, defaultColor: 0, imageData: imageData(6, 4,
        x => Array(3).fill(x === 1 ? 0 : 255)) } },
    { name: 'First clipped', left: 1, top: 1, clipping: true, imageData: solid(8, 6, [0, 180, 0]) },
    { name: 'Masked clipped', left: 3, top: 2, clipping: true, imageData: solid(4, 4, [240, 200, 0]),
      mask: { left: 4, top: 2, defaultColor: 0, imageData: solid(2, 4, [255, 255, 255]) } },
    { name: 'Hidden base', hidden: true, left: 0, top: 7, imageData: solid(4, 2, [255, 0, 0]) },
    { name: 'Hidden base clipped', left: 0, top: 7, clipping: true, imageData: solid(4, 2, [255, 0, 255]) },
    { name: 'Separate group', children: [
      { name: 'Orphan clipped', left: 8, top: 7, clipping: true, imageData: solid(4, 2, [255, 0, 255]) },
    ] },
  ] });
}

function vectorFixture() {
  const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] });
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Vector background', imageData: solid(12, 10, [20, 40, 100]) },
    { name: 'Vector rectangle', vectorFill: { type: 'color', color: { r: 0, g: 180, b: 0 } },
      vectorMask: { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [
        knot(3, 2), knot(9, 2), knot(9, 8), knot(3, 8),
      ] }] } },
    { name: 'Vector clipped', left: 0, top: 0, clipping: true, imageData: solid(6, 10, [240, 200, 0]) },
  ] });
}

function translucentClippingFixture(blendMode = 'normal') {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: `Translucent ${blendMode} base`, imageData: solid(12, 10, [200, 1, 0, 128]) },
    { name: 'Half opacity clipped', clipping: true, opacity: 0.5, blendMode,
      imageData: solid(12, 10, [0, 0, 200]) },
  ] });
}

function groupMasksFixture() {
  const mask = (left, top, width, height, defaultColor, colorAt) => ({
    left, top, defaultColor, imageData: imageData(width, height, colorAt),
  });
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Group background', imageData: solid(12, 10, [20, 40, 100]) },
    { name: 'Outer mask', blendMode: 'pass through',
      mask: mask(2, 2, 6, 4, 255, x => Array(3).fill(x < 2 ? 0 : 255)), children: [
        { name: 'Inner mask', blendMode: 'pass through',
          mask: mask(4, 2, 3, 4, 0, () => [255, 255, 255]), children: [
            { name: 'Masked child', left: 1, top: 1, imageData: solid(8, 6, [220, 30, 30]),
              mask: mask(5, 2, 2, 4, 0, () => [255, 255, 255]) },
            { name: 'Default child', left: 8, top: 2, imageData: solid(2, 2, [220, 30, 30]) },
          ] },
        { name: 'Outer default', left: 9, top: 4, imageData: solid(2, 2, [220, 30, 30]) },
      ] },
    { name: 'Disabled group', blendMode: 'pass through',
      mask: { ...mask(0, 7, 2, 2, 0, () => [0, 0, 0]), disabled: true }, children: [
        { name: 'Visible child', left: 0, top: 7, imageData: solid(2, 2, [0, 180, 0]) },
      ] },
    { name: 'Hidden group', hidden: true, blendMode: 'pass through',
      mask: mask(3, 7, 2, 2, 255, () => [255, 255, 255]), children: [
        { name: 'Hidden child', left: 3, top: 7, imageData: solid(2, 2, [240, 200, 0]) },
      ] },
  ] });
}

function translucentGroupMaskFixture() {
  function group(name, blendMode, left) {
    return {
      name, blendMode, opacity: 128 / 255,
      mask: { left, top: 1, defaultColor: 0, imageData: imageData(3, 4, x => Array(3).fill([128, 255, 0][x])) },
      children: [
        { name: 'Red', left, top: 1, imageData: solid(4, 4, [255, 0, 0]) },
        { name: 'Green', left, top: 1, imageData: solid(4, 4, [0, 255, 0]),
          mask: { left, top: 1, defaultColor: 0, imageData: solid(4, 4, [128, 128, 128]) } },
      ],
    };
  }
  return writePsdBuffer({ width: 12, height: 6, children: [
    { name: 'Blue backdrop', top: 3, imageData: solid(12, 3, [0, 0, 255]) },
    group('Translucent Normal', 'normal', 1), group('Translucent Pass Through', 'pass through', 7),
  ] });
}

function colorModesFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Mode background', imageData: solid(12, 10, [200, 20, 20]) },
    { name: 'Lighter', left: 0, top: 0, blendMode: 'lighter color',
      imageData: solid(6, 10, [30, 100, 100]) },
    { name: 'Darker', left: 6, top: 0, blendMode: 'darker color',
      imageData: solid(6, 10, [30, 100, 100]) },
  ] });
}

function backdropFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'White backdrop', imageData: solid(6, 10, [255, 255, 255]) },
    { name: 'Pass', blendMode: 'pass through', children: [
      { name: 'Red', blendMode: 'exclusion', imageData: solid(12, 10, [255, 0, 0]) },
    ] },
    { name: 'Green', clipping: true, blendMode: 'lighter color', imageData: solid(12, 5, [0, 255, 0]) },
    { name: 'Second pass', blendMode: 'pass through', children: [
      { name: 'Red', top: 7, blendMode: 'exclusion', imageData: solid(5, 3, [255, 0, 0]) },
    ] },
    { name: 'Normal paint', top: 7, clipping: true, imageData: solid(5, 3, [0, 255, 0]) },
    { name: 'Hidden clip', top: 7, clipping: true, hidden: true, blendMode: 'lighter color',
      imageData: solid(5, 3, [255, 255, 255]) },
  ] });
}

function gradientFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Gradient background', imageData: solid(12, 10, [20, 40, 100]) },
    { name: 'Gradient base', left: 2, top: 2, opacity: 0.75, imageData: solid(8, 6, [180, 30, 30]),
      effects: { gradientOverlay: [{ enabled: true, blendMode: 'normal', opacity: 1, align: true,
        reverse: false, scale: 1, type: 'linear', angle: 0,
        gradient: { name: 'Red to blue', type: 'solid', smoothness: 1, colorStops: [
          { location: 0.25, midpoint: 0.5, color: { r: 255, g: 0, b: 0 } },
          { location: 0.75, midpoint: 0.5, color: { r: 0, g: 0, b: 255 } },
        ], opacityStops: [
          { location: 0, midpoint: 0.5, opacity: 1 }, { location: 1, midpoint: 0.5, opacity: 1 },
        ] },
      }] } },
    { name: 'Gradient existing clip', left: 2, top: 2, opacity: 0.5, clipping: true,
      imageData: solid(8, 6, [0, 180, 0]) },
  ] });
}

function adjustmentAndEffectsFixture() {
  const pixels = value => ({ units: 'Pixels', value });
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Adjustment base', left: 0, top: 0, opacity: 0.5,
      imageData: imageData(4, 4, x => x < 2 ? [100, 100, 100, 128] : [255, 255, 255, 128]) },
    { name: 'Brighten', clipping: true, opacity: 0.5,
      adjustment: { type: 'brightness/contrast', brightness: 14, contrast: 0, useLegacy: false } },
    { name: 'Effects base', left: 7, top: 3, imageData: solid(2, 2, [200, 30, 30]),
      effects: {
        dropShadow: [{ enabled: true, blendMode: 'multiply', color: { r: 0, g: 0, b: 0 },
          opacity: 0.5, useGlobalLight: false, angle: 90, distance: pixels(3), size: pixels(0), choke: pixels(0) }],
        stroke: [{ enabled: true, blendMode: 'normal', fillType: 'color', position: 'outside',
          color: { r: 255, g: 255, b: 255 }, opacity: 1, size: pixels(1) }],
      } },
  ] });
}

function overlapMaskFixture() {
  return writePsdBuffer({ width: 10, height: 5, children: [
    { name: 'Soft group', blendMode: 'pass through',
      mask: { left: 2, top: 1, defaultColor: 255, imageData: solid(6, 3, [128, 128, 128]) },
      children: [
        { name: 'Red', left: 1, top: 0, imageData: solid(8, 5, [255, 0, 0]) },
        { name: 'Green', left: 3, top: 1, imageData: solid(5, 3, [0, 255, 0]),
          mask: { left: 3, top: 1, imageData: solid(5, 3, [128, 128, 128]) } },
        { name: 'Blue', left: 4, top: 2, imageData: solid(3, 1, [0, 0, 255, 128]) },
        { name: 'Cover', left: 6, top: 2, imageData: solid(1, 1, [255, 255, 255]) },
      ] },
  ] });
}

function curvesAndHueFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Curve base', left: 0, top: 0, opacity: 0.5,
      imageData: imageData(4, 4, x => [40, 80, 120, x === 0 ? 255 : 128]) },
    { name: 'Invert curve', clipping: true,
      adjustment: { type: 'curves', rgb: [{ input: 0, output: 255 }, { input: 255, output: 0 }] } },
    { name: 'Hue base', left: 7, top: 0, opacity: 0.5,
      imageData: solid(4, 4, [255, 0, 0, 128]) },
    { name: 'Rotate hue', clipping: true, opacity: 0.5,
      adjustment: { type: 'hue/saturation',
        master: { a: 0, b: 0, c: 0, d: 0, hue: 120, saturation: 0, lightness: 0 } } },
  ] });
}

function stackedMasksAndCenterStrokeFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Stack base', left: 1, top: 1, opacity: 0.5,
      imageData: solid(6, 3, [255, 0, 0, 128]) },
    { name: 'Masked invert', clipping: true,
      adjustment: { type: 'curves', rgb: [{ input: 0, output: 255 }, { input: 255, output: 0 }] },
      mask: { left: 3, top: 1, defaultColor: 255, positionRelativeToLayer: false,
        imageData: imageData(3, 3, x => Array(3).fill([255, 128, 0][x])) } },
    { name: 'Stack hue', clipping: true,
      adjustment: { type: 'hue/saturation',
        master: { a: 0, b: 0, c: 0, d: 0, hue: 120, saturation: 0, lightness: 0 } } },
    { name: 'Centered source', left: 8, top: 5, imageData: solid(3, 3, [200, 30, 30]),
      effects: { stroke: [{ enabled: true, blendMode: 'normal', fillType: 'color', position: 'center',
        color: { r: 255, g: 255, b: 255 }, opacity: 1, size: { units: 'Pixels', value: 2 } }] } },
  ] });
}

function documentAdjustmentsFixture(translucent = false) {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Document red', imageData: solid(12, 10, [255, 0, 0, translucent ? 128 : 255]) },
    { name: 'Offset blue', left: 4, top: 2, imageData: solid(3, 5, [0, 0, 255]) },
    { name: 'Document invert', opacity: 0.5,
      adjustment: { type: 'curves', rgb: [{ input: 0, output: 255 }, { input: 255, output: 0 }] },
      mask: { left: 3, top: 2, defaultColor: 0, positionRelativeToLayer: false,
        imageData: imageData(3, 5, x => Array(3).fill([255, 255, 0][x])) } },
    { name: 'Document hue', adjustment: { type: 'hue/saturation',
      master: { a: 0, b: 0, c: 0, d: 0, hue: 120, saturation: 0, lightness: 0 } } },
  ] });
}

function insideStrokeAndColorizeFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Colorize gray', left: 1, top: 1, imageData: solid(3, 3, [128, 128, 128]) },
    { name: 'Red colorize', clipping: true, adjustment: { type: 'hue/saturation',
      master: { a: 256, b: 0, c: 100, d: 0, hue: 0, saturation: 0, lightness: 0 } } },
    { name: 'Inside source', left: 7, top: 4, imageData: solid(4, 4, [20, 40, 100]),
      effects: { stroke: [{ enabled: true, position: 'inside', fillType: 'color', blendMode: 'normal',
        color: { r: 255, g: 255, b: 255 }, opacity: 1, size: { units: 'Pixels', value: 1 } }] } },
  ] });
}

function nestedSoftMasksFixture() {
  const soft = () => ({ left: 0, top: 0, defaultColor: 0, imageData: solid(12, 10, [128, 128, 128]) });
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'White paper', imageData: solid(12, 10, [255, 255, 255]) },
    { name: 'Soft outer', blendMode: 'pass through', mask: soft(), children: [
      { name: 'Outer green', left: 0, top: 1, imageData: solid(2, 4, [0, 255, 0]) },
      { name: 'Soft inner', blendMode: 'pass through', mask: soft(), children: [
        { name: 'Lower red', left: 2, top: 1, imageData: solid(5, 4, [255, 0, 0]) },
        { name: 'Upper blue', left: 4, top: 1, imageData: solid(5, 4, [0, 0, 255]) },
      ] },
    ] },
  ] });
}

function passThroughAdjustmentFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Group backdrop', imageData: solid(12, 10, [255, 0, 0]) },
    { name: 'Pass group', blendMode: 'pass through', children: [
      { name: 'Masked group invert', adjustment: { type: 'curves',
        rgb: [{ input: 0, output: 255 }, { input: 255, output: 0 }] },
        mask: { left: 3, top: 2, defaultColor: 0, imageData: solid(4, 4, [255, 255, 255]) } },
      { name: 'Group foreground', left: 5, top: 2, imageData: solid(2, 4, [0, 0, 255]) },
    ] },
  ] });
}

function isolatedGroupFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Isolated group', blendMode: 'normal', children: [
      { name: 'Isolated base', imageData: imageData(12, 10,
        x => [255, 0, 0, x < 3 ? 0 : x < 6 ? 128 : 255]) },
      { name: 'Isolated invert', adjustment: { type: 'invert' } },
      { name: 'Isolated black', clipping: true, opacity: 0.5, imageData: solid(12, 10, [0, 0, 0]) },
    ] },
  ] });
}

function exposureFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Exposure gray', imageData: solid(12, 10, [76, 76, 76]) },
    { name: 'Offset exposure', clipping: true,
      adjustment: { type: 'exposure', exposure: 0, offset: 0.1738000065088272, gamma: 1 } },
  ] });
}

function screenGroupSnapshotFixture(control = false) {
  const backdrop = { name: control ? 'Screen control' : 'Screen backdrop', imageData: solid(12, 10, [32, 64, 96, 128]) };
  if (control) return writePsdBuffer({ width: 12, height: 10, children: [backdrop] });
  return writePsdBuffer({ width: 12, height: 10, children: [
    backdrop,
    { name: 'Screen group', blendMode: 'screen', children: [
      { name: 'Nested normal', blendMode: 'normal', children: [
        { name: 'Red half', imageData: solid(7, 5, [255, 0, 0, 128]) },
        { name: 'First invert', adjustment: { type: 'invert' } },
      ] },
      { name: 'Blue paint', left: 4, imageData: solid(4, 5, [0, 0, 255]) },
      { name: 'Second invert', adjustment: { type: 'invert' } },
    ] },
  ] });
}

function maskedSubgroupSnapshotFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Normal group', blendMode: 'normal', children: [
      { name: 'Under red', imageData: solid(8, 5, [255, 0, 0]) },
      { name: 'Pass masked', blendMode: 'pass through',
        mask: { left: 4, top: 0, defaultColor: 0, imageData: solid(6, 5, [128, 128, 128]) }, children: [
          { name: 'Over blue', left: 4, imageData: solid(6, 5, [0, 0, 255]) },
          { name: 'Pass invert', adjustment: { type: 'invert' } },
        ] },
    ] },
  ] });
}

function clippedDoubleStrokeFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Stroke base', left: 1, top: 1, imageData: solid(10, 8, [180, 30, 30]) },
    { name: 'Rectangle', left: 3, top: 2, clipping: true, imageData: solid(5, 5, [0, 180, 0]),
      effects: { scale: 1, stroke: [
        { enabled: true, position: 'outside', fillType: 'color', blendMode: 'normal',
          color: { r: 255, g: 255, b: 255 }, opacity: 1, size: { units: 'Pixels', value: 1 } },
        { enabled: true, position: 'inside', fillType: 'color', blendMode: 'normal',
          color: { r: 0, g: 0, b: 255 }, opacity: 1, size: { units: 'Pixels', value: 1 } },
      ] } },
  ] });
}

function clippedColorOverlayFixture(inset) {
  const prefix = inset ? 'With inset' : 'Overlay only';
  const names = [`${prefix} base`, `${prefix} paint`, `${prefix} later clip`];
  const child = imageData(9, 8, (x, y) => x === 7 && y === 5 ? [0, 0, 0, 0] : [0, 255, 0, 255]);
  const effects = { scale: 1, solidFill: [{ enabled: true, blendMode: 'normal', opacity: 1, color: { r: 0, g: 0, b: 255 } }] };
  if (inset) effects.stroke = [{ enabled: true, position: 'inside', fillType: 'color', blendMode: 'normal',
    color: { r: 255, g: 255, b: 0 }, opacity: 1, size: { units: 'Pixels', value: 2 } }];
  const buffer = writePsdBuffer({
    width: 16, height: 13,
    imageResources: { versionInfo: { hasRealMergedData: false, writerName: '', readerName: '', fileVersion: 1 } },
    children: [
      { name: names[0], left: 2, top: 2, imageData: solid(12, 10, [255, 0, 0]),
        mask: { left: 4, top: 3, defaultColor: 255, imageData: imageData(8, 8, (x, y) => {
          const value = x === 2 && y === 2 ? 0 : y === 3 && (x === 0 || x === 3) ? 128 : 255;
          return [value, value, value];
        }) },
      },
      { name: names[1], left: 4, top: 3, clipping: true, imageData: child, effects },
      { name: names[2], left: 5, top: 8, clipping: true, imageData: solid(2, 1, [255, 0, 255]) },
    ],
  });
  const parsed = readFixturePixels(buffer, { skipCompositeImageData: true });
  assert.equal(parsed.imageResources.versionInfo.hasRealMergedData, false);
  assert.deepEqual(parsed.children[1].imageData, child);
  assert.deepEqual(parsed.children[1].effects.solidFill, effects.solidFill);
  assert.deepEqual(parsed.children[1].effects.stroke, effects.stroke);
  return { buffer, names, child };
}

function clippedVectorBordersFixture(hostEffects = false) {
  const rgb = ([r, g, b]) => ({ r, g, b });
  function rectangle(name, left, top, width, height, paint, border, borderWidth) {
    return {
      name, left: left - 1, top: top - 1, opacity: 1, blendMode: 'normal',
      imageData: imageData(width + 2, height + 2, (x, y) => {
        const distance = Math.min(x - 1, y - 1, width - x, height - y);
        return distance < 0 ? [0, 0, 0, 0] : distance < borderWidth ? border : paint;
      }),
      vectorMask: { paths: [{ open: false, operation: 'combine', fillRule: 'even-odd', knots: [
        [left, top], [left + width, top], [left + width, top + height], [left, top + height],
      ].map(([x, y]) => ({ linked: false, points: [x, y, x, y, x, y] })) }] },
      vectorFill: { type: 'color', color: rgb(paint) },
      vectorStroke: {
        strokeEnabled: true, fillEnabled: true, lineWidth: { units: 'Pixels', value: borderWidth },
        lineDashOffset: { units: 'Points', value: 0 }, miterLimit: 100, lineCapType: 'butt', lineJoinType: 'miter',
        lineAlignment: 'inside', scaleLock: false, strokeAdjust: false, lineDashSet: [],
        opacity: 1, blendMode: 'normal', resolution: 72, content: { type: 'color', color: rgb(border) },
      },
    };
  }
  const parent = {
    ...rectangle(hostEffects ? 'Parent with effects' : 'Parent', 2, 5, 17, 16, [180, 180, 180], [255, 0, 0], 3),
    mask: { left: 8, top: 5, defaultColor: 255, imageData: imageData(10, 10, (x, y) => {
      const hole = (x === 1 && y === 1) || (hostEffects && ((x === 4 && y === 5) || (x === 9 && y === 6)));
      const gray = hole ? 0 : x === 8 && y === 6 ? 128 : 255;
      return [gray, gray, gray];
    }) },
  };
  if (hostEffects) parent.effects = { scale: 1,
    gradientOverlay: [{ enabled: true, blendMode: 'normal', opacity: 0.5, align: true, type: 'linear', angle: 0, scale: 1,
      gradient: { name: 'Constant warm color', type: 'solid', smoothness: 1,
        colorStops: [0, 1].map(location => ({ color: { r: 248, g: 232, b: 208 }, location, midpoint: 0.5 })),
        opacityStops: [0, 1].map(location => ({ opacity: 1, location, midpoint: 0.5 })),
      } }],
    stroke: [{ enabled: true, position: 'inside', fillType: 'color', blendMode: 'normal',
      color: { r: 0, g: 255, b: 0 }, opacity: 1, size: { units: 'Pixels', value: 2 } }],
  };
  const child = {
    ...rectangle('Child', 8, 2, 16, 16, [128, 128, 255], [0, 0, 255], 4), clipping: true,
    effects: { scale: 1,
      solidFill: [{ enabled: true, opacity: 1, blendMode: 'normal', color: { r: 8, g: 24, b: 80 } }],
      stroke: [{ enabled: true, position: 'inside', fillType: 'color', blendMode: 'normal',
        color: { r: 255, g: 255, b: 0 }, opacity: 1, size: { units: 'Pixels', value: 2 } }],
    },
  };
  const buffer = writePsdBuffer({
    width: 32, height: 32, children: [parent, child],
    imageResources: { versionInfo: { hasRealMergedData: false, writerName: '', readerName: '', fileVersion: 1 } },
  });
  const parsed = readFixturePixels(buffer, { skipCompositeImageData: true });
  assert.equal(parsed.imageResources.versionInfo.hasRealMergedData, false);
  for (const [actual, expected] of [[parsed.children[0], parent], [parsed.children[1], child]]) {
    assert.deepEqual(actual.imageData, expected.imageData);
    assert.deepEqual(actual.vectorMask.paths, expected.vectorMask.paths);
    assert.deepEqual(actual.vectorFill, expected.vectorFill);
    assert.deepEqual(actual.vectorStroke, expected.vectorStroke);
  }
  if (hostEffects) {
    assert.deepEqual(parsed.children[0].effects.gradientOverlay, parent.effects.gradientOverlay);
    assert.deepEqual(parsed.children[0].effects.stroke, parent.effects.stroke);
  }
  assert.deepEqual(parsed.children[1].effects.solidFill, child.effects.solidFill);
  assert.deepEqual(parsed.children[1].effects.stroke, child.effects.stroke);
  return { buffer, parent, child };
}

function reducedOpacityStrokePairFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    { name: 'Translucent rectangle', left: 3, top: 2, opacity: 128 / 255,
      imageData: imageData(5, 5, x => [255, 0, 0, x === 0 ? 128 : 255]),
      effects: { stroke: [
        { enabled: true, position: 'outside', fillType: 'color', blendMode: 'normal',
          color: { r: 0, g: 0, b: 255 }, opacity: 1, size: { units: 'Pixels', value: 1 } },
        { enabled: true, position: 'inside', fillType: 'color', blendMode: 'normal',
          color: { r: 0, g: 255, b: 0 }, opacity: 1, size: { units: 'Pixels', value: 1 } },
      ] } },
  ] });
}

const outsideStroke = {
  enabled: true, position: 'outside', blendMode: 'normal', opacity: 1, size: { units: 'Pixels', value: 1 },
};

function fadingVectorLayer(name, stroke) {
  return { name, left: 3, top: 2,
    imageData: imageData(6, 6, (x, y) => [255, 0, 0, y > 0 && y < 5 ? [0, 255, 128, 64, 0, 0][x] : 0]),
    vectorMask: { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero',
      knots: [[4, 3], [8, 3], [8, 7], [4, 7]].map(([x, y]) => ({ linked: false, points: [x, y, x, y, x, y] })),
    }] },
    vectorFill: {
      type: 'solid', name: 'Fading paint', smoothness: 1,
      colorStops: [
        { color: { r: 255, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
        { color: { r: 255, g: 0, b: 0 }, location: 1, midpoint: 0.5 },
      ],
      opacityStops: [
        { opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 0, location: 1, midpoint: 0.5 },
      ],
    },
    effects: { scale: 1, stroke: [{ ...outsideStroke, ...stroke }] },
  };
}

function gradientShapeOutsetFixture() {
  return writePsdBuffer({ width: 12, height: 10, children: [
    fadingVectorLayer('Fading vector fill', { fillType: 'color', color: { r: 0, g: 255, b: 0 } }),
  ] });
}

function compoundStrokeFixture() {
  const inside = (x, y, [left, top, right, bottom]) => x >= left && x < right && y >= top && y < bottom;
  function source(name, position, left, color) {
    const rim = [left, 2, left + 14, 14];
    const holes = [[left + 2, 5, left + 6, 10], [left + 8, 5, left + 12, 10]];
    return {
      name, left: left - 1, top: 1,
      imageData: imageData(16, 14, (dx, dy) => {
        const x = left + dx - 1, y = dy + 1;
        return inside(x, y, rim) && !holes.some(hole => inside(x, y, hole))
          ? [255, 0, 0, 104 + 4 * (x - left)] : [0, 0, 0, 0];
      }),
      vectorMask: { paths: [rim, ...holes].map(([x, y, right, bottom], i) => ({
        open: false, ...(i === 0 ? { operation: 'combine' } : {}), fillRule: 'even-odd',
        // All three subpaths wind the same way. Only even-odd cuts the holes.
        knots: [[x, y], [right, y], [right, bottom], [x, bottom]]
          .map(([kx, ky]) => ({ linked: false, points: [kx, ky, kx, ky, kx, ky] })),
      })) },
      vectorFill: {
        type: 'solid', style: 'linear', name: 'Fading red', align: true, angle: 0, scale: 1,
        colorStops: [0, 1].map(location => ({ color: { r: 255, g: 0, b: 0 }, location, midpoint: 0.5 })),
        opacityStops: [104, 156].map((alpha, location) => ({ opacity: alpha / 255, location, midpoint: 0.5 })),
      },
      effects: { scale: 1, stroke: [{ ...outsideStroke, position, fillType: 'color', color }] },
    };
  }
  const children = [
    source('Fading compound outside', 'outside', 0, { r: 0, g: 255, b: 0 }),
    source('Fading compound inside', 'inside', 18, { r: 0, g: 0, b: 255 }),
  ];
  const buffer = writePsdBuffer({
    width: 32, height: 16, children,
    imageResources: { versionInfo: { hasRealMergedData: false, writerName: '', readerName: '', fileVersion: 1 } },
  });
  const parsed = readFixturePixels(buffer, { skipCompositeImageData: true });
  assert.equal(parsed.imageResources.versionInfo.hasRealMergedData, false);
  for (const [i, layer] of parsed.children.entries()) {
    assert.deepEqual(layer.vectorMask.paths, children[i].vectorMask.paths);
    assert.equal(layer.vectorFill.style, 'linear');
    assert.deepEqual(layer.effects.stroke, children[i].effects.stroke);
    assert.deepEqual(layer.imageData, children[i].imageData);
  }
  return { buffer, children };
}

function gradientStrokeFixture() {
  const gradient = {
    name: 'Opaque RGB ramp', type: 'solid', style: 'linear', smoothness: 1,
    angle: 0, align: true, scale: 1, dither: false, reverse: false, offset: { x: 0, y: 0 },
    colorStops: [
      { color: { r: 24, g: 176, b: 232 }, location: 0, midpoint: 0.5 },
      { color: { r: 240, g: 48, b: 16 }, location: 1, midpoint: 0.5 },
    ],
    opacityStops: [
      { opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 1, location: 1, midpoint: 0.5 },
    ],
  };
  const stroke = { fillType: 'gradient', gradient };
  const source = fadingVectorLayer('Gradient stroke source', stroke);
  const buffer = writePsdBuffer({ width: 12, height: 10, children: [source] });
  const [parsed] = readPsd(buffer, { skipLayerImageData: true, skipCompositeImageData: true }).children;
  assert.equal(parsed.effects.scale, 1);
  assert.deepEqual(parsed.effects.stroke, [{ ...outsideStroke, ...stroke }]);
  return buffer;
}

const patternColors = [[17, 43, 199, 255], [203, 22, 57, 255], [12, 216, 103, 255], [220, 166, 35, 255]];
const patternReference = { x: 5, y: 3 };
const strokeSides = [
  ...[4, 5, 6, 7].flatMap(x => [[x, 2], [x, 7]]),
  ...[3, 4, 5, 6].flatMap(y => [[3, y], [8, y]]),
];

function patternColorAt(x, y) {
  const column = ((x - patternReference.x) % 2 + 2) % 2;
  const row = ((y - patternReference.y) % 2 + 2) % 2;
  return patternColors[row * 2 + column];
}

function linkFixturePattern(buffer) {
  // ag-psd 31.0.2 reads a boolean Lnkd but cannot serialize it. Replace the
  // fixture's optional present flag in its sole effects block, keeping the
  // declared section length and descriptor item count intact.
  const section = buffer.indexOf('8BIMlfx2');
  assert(section >= 0 && buffer.indexOf('8BIMlfx2', section + 8) === -1);
  const start = section + 12;
  const end = start + buffer.readUInt32BE(section + 8);
  const placeholder = Buffer.from('\0\0\0\x07presentbool\x01');
  const linked = Buffer.from('\0\0\0\0Lnkdbool\x01');
  const offset = buffer.indexOf(placeholder, start);
  assert(offset >= start && offset + placeholder.length <= end && end <= buffer.length);
  buffer.copyWithin(offset + linked.length, offset + placeholder.length, end);
  buffer.set(linked, offset);
  buffer.fill(0, end - (placeholder.length - linked.length), end);
}

function patternStrokeFixture(stale = false, overlap = false) {
  const label = stale ? 'Stale tile' : 'Linked tile';
  const tile = {
    name: 'Four opaque colors', id: 'outside-stroke-tile', x: 2, y: 2,
    bounds: { x: 0, y: 0, w: 2, h: 2 }, data: new Uint8Array(patternColors.flat()),
  };
  const placement = { name: tile.name, id: tile.id, phase: { x: 0, y: 0 } };
  const stroke = { fillType: 'pattern', present: true, pattern: placement };
  const stalePixel = [94, 73, 52, 255];
  const sideColor = (x, y) => stale && x === 8 && y === 5 ? stalePixel : patternColorAt(x, y);
  const composite = imageData(12, 10, (x, y) => {
    if (strokeSides.some(([sideX, sideY]) => sideX === x && sideY === y)) return sideColor(x, y);
    if (x >= 4 && x < 8 && y >= 3 && y < 7) return [255, 0, 0, [255, 128, 64, 0][x - 4]];
    if ((x === 3 || x === 8) && (y === 2 || y === 7)) {
      return [...patternColorAt(x, y).slice(0, 3), Math.round(255 * Math.PI / 4)];
    }
    return [0, 0, 0, 0];
  });
  const buffer = writePsdBuffer({
    width: 12, height: 10, imageData: composite, patterns: [tile],
    imageResources: { versionInfo: { hasRealMergedData: true, writerName: '', readerName: '', fileVersion: 1 } },
    children: [
      { ...fadingVectorLayer(`${label} source`, stroke), referencePoint: patternReference },
      ...(overlap ? [{ name: 'Cover', imageData: composite }] : []),
    ],
  });
  linkFixturePattern(buffer);
  const parsed = readFixturePixels(buffer, { skipLayerImageData: true });
  assert.equal(parsed.imageResources.versionInfo.hasRealMergedData, true);
  assert.equal(parsed.channels, 4);
  assert.deepEqual(parsed.patterns, [tile]);
  assert.deepEqual(parsed.children[0].referencePoint, patternReference);
  assert.equal(parsed.children[0].effects.scale, 1);
  assert.deepEqual(parsed.children[0].effects.stroke, [{
    ...outsideStroke, fillType: 'pattern', pattern: { ...placement, linked: true },
  }]);
  const merged = parsed.imageData;
  assert.equal(merged.data[3], 0, 'Saved composite outside the stroke is transparent');
  for (const [x, y] of strokeSides) {
    const offset = (y * merged.width + x) * 4;
    assert.deepEqual([...merged.data.subarray(offset, offset + 4)], sideColor(x, y), 'Serialized stroke witness');
  }
  return buffer;
}

// Analytic colors can round during canvas readback. Only translucent RGB
// gets one premultiplied step. Opacity and same-engine controls stay exact.
function checkRasterPixel(actual, expected, label) {
  const alpha = expected[3];
  assert.equal(actual[3], alpha, label + ' alpha');
  if (alpha === 0 || alpha === 255) return assert.deepEqual(actual, expected, label);
  for (let i = 0; i < 3; i++) {
    const delta = Math.round(actual[i] * alpha / 255) - Math.round(expected[i] * alpha / 255);
    assert(Math.abs(delta) <= 1, label + ' premultiplied color');
  }
}

function fadingRasterStrokeFixture(shape, position = 'outside') {
  const name = `${position === 'center' ? 'Centered fading' : 'Fading'} raster ${shape}`;
  const left = 6, top = 6, width = 13, height = 9, strokeSize = 3;
  const centerX = 6, centerY = 4;
  const alphaAt = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return 0;
    if (shape === 'ellipse' && ((x - centerX) / centerX) ** 2 + ((y - centerY) / centerY) ** 2 > 1) return 0;
    return 64 + 9 * x + 5 * y;
  };
  const paint = imageData(width, height, (x, y) => {
    const alpha = alphaAt(x, y);
    return [alpha ? 255 : 0, 0, 0, alpha];
  });
  const stroke = { ...outsideStroke, position, size: { units: 'Pixels', value: strokeSize },
    fillType: 'color', color: { r: 0, g: 0, b: 255 } };
  // Leave the composite empty. The importer must derive the outline from
  // the raster and its style, including on files with no usable preview.
  const buffer = writePsdBuffer({
    width: 25, height: 21,
    imageResources: { versionInfo: { hasRealMergedData: false, writerName: '', readerName: '', fileVersion: 1 } },
    children: [{ name, left, top, blendMode: 'normal', imageData: paint, effects: { scale: 1, stroke: [stroke] } }],
  });

  const samples = [];
  for (const [x, y, dx, dy] of [[0, centerY, -1, 0], [width - 1, centerY, 1, 0],
    [centerX, 0, 0, -1], [centerX, height - 1, 0, 1]]) {
    const boundaryAlpha = alphaAt(x, y);
    if (position === 'center') {
      // On these straight edges a half-pixel adds 128 at distance one
      // and leaves the excess over 127 at distance two.
      for (const [distance, alpha] of [[1, Math.min(255, boundaryAlpha + 128)], [2, Math.max(0, boundaryAlpha - 127)], [3, 0]]) {
        const px = x + dx * distance, py = y + dy * distance;
        samples.push([left + px, top + py, [0, 0, alpha ? 255 : 0, alpha], `centered stroke at axial distance ${distance}`]);
      }
      continue;
    }
    for (const [distance, rgba, label] of [
      [1, [0, 0, 255, 255], 'inner stroke'],
      [2, [0, 0, 255, 255], 'opaque pixel next to the far edge'],
      [3, [0, 0, 255, boundaryAlpha], 'far edge copies the boundary alpha'],
      [4, [0, 0, 0, 0], 'dry pixel beyond the edge'],
    ]) samples.push([left + x + dx * distance, top + y + dy * distance, rgba, label]);
  }
  if (position === 'center') {
    samples.push([left + centerX, top + centerY, [0, 0, 255, 255], 'opaque stroke above the translucent center']);
    // The corner has alpha 212 and the (2,1) fringe covers 68 of 255 levels.
    samples.push([left + width + 1, top + height, [0, 0, 255, 25], 'centered stroke at the diagonal fringe']);
  }
  const parsed = readFixturePixels(buffer, { skipCompositeImageData: true });
  const [parsedPaint] = parsed.children;
  assert.equal(parsed.imageResources.versionInfo.hasRealMergedData, false);
  assert.deepEqual(parsedPaint.effects.stroke, [stroke]);
  assert.deepEqual(parsedPaint.imageData, paint);
  return { buffer, name, left, top, paint, samples };
}

function rasterTextFixture() {
  const reference = [[255, 255, 255], [248, 233, 236], [230, 170, 184], [216, 107, 134], [200, 0, 70]];
  const glyph = imageData(5, 1, x => [200, 0, 70, [0, 34, 119, 187, 255][x]]);
  return writePsdBuffer({
    width: 5, height: 2,
    // Both rows use the same glyph. One stale pixel disqualifies the entire second row.
    imageData: imageData(5, 2, (x, y) => y === 1 && x === 4 ? [199, 0, 70] : reference[x]),
    imageResources: { versionInfo: { hasRealMergedData: true, writerName: '', readerName: '', fileVersion: 1 } },
    children: [
      { name: 'Text backing', imageData: solid(5, 2, [255, 255, 255]) },
      { name: 'Verified glyph', text: { text: 'A' }, imageData: glyph },
      { name: 'Stale reference', top: 1, text: { text: 'B' }, imageData: glyph },
    ],
  });
}

function tooDeepFixture() {
  let layer = { name: 'Leaf', imageData: solid(1, 1, [255, 0, 0]) };
  for (let depth = 1; depth <= 22; depth++) layer = { name: 'Group ' + depth, children: [layer] };
  return writePsdBuffer({ width: sx, height: sy, children: [layer] });
}

async function decodePng(page, dataUrl) {
  return page.evaluate(async ({ src, sx, sy }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    // Hash every decoded row in strips so the verifier does not allocate another
    // full-size canvas, RGBA buffer and digest input alongside the editor.
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = sy;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const pixels = [];
    const digest = [];
    for (let y = 0; y < height; y += sy) {
      ctx.clearRect(0, 0, width, sy);
      ctx.drawImage(image, 0, y, width, sy, 0, 0, width, sy);
      const data = ctx.getImageData(0, 0, width, sy).data;
      digest.push(...new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
      for (let x = 0; x < width; x += sx) {
        const index = x * 4;
        pixels.push(...data.subarray(index, index + 4));
      }
    }
    canvas.width = canvas.height = 0;
    image.removeAttribute('src');
    return { width, height, pixels, digest };
  }, { src: dataUrl, sx, sy });
}

function pixelAt(image, x, y) {
  const index = (y * (image.width / sx) + x) * 4;
  return image.pixels.slice(index, index + 4);
}

function assertComposite(image) {
  assert.deepEqual([image.width, image.height], [dimensions.width, dimensions.height]);
  const blended = alpha => [
    ...baseColor.map((base, i) => Math.round(base * (1 - (1 - multiplyColor[i] / 255) * alpha))),
    255,
  ];
  const samples = [
    { x: 19, y: 1, rgba: [...baseColor, 255], label: 'hidden ancestor' },
    { x: 4, y: 5, rgba: blended(multiplyOpacity), label: 'mask default outside absolute bounds', tolerance: 2 },
    { x: 6, y: 5, rgba: [...baseColor, 255], label: 'absolute black mask' },
    { x: 7, y: 5, rgba: blended(multiplyOpacity * 128 / 255), label: 'absolute partial mask', tolerance: 2 },
    { x: 8, y: 5, rgba: blended(multiplyOpacity), label: 'nested opacity and multiply blend', tolerance: 2 },
    { x: 0, y: 10, rgba: [0, 96, 224, 255], label: 'relative mask on negative layer offset' },
    { x: 2, y: 10, rgba: [...baseColor, 255], label: 'relative mask right edge' },
    { x: 0, y: 13, rgba: [...baseColor, 255], label: 'relative mask bottom edge' },
    { x: 15, y: 11, rgba: [48, 180, 96, 255], label: 'disabled mask' },
    { x: 17, y: 11, rgba: [...baseColor, 255], label: 'real raster mask default' },
    { x: 18, y: 11, rgba: [240, 40, 120, 255], label: 'real raster mask only' },
  ];
  for (const { x, y, rgba, label, tolerance = 0 } of samples) {
    const actual = pixelAt(image, x, y);
    assert(actual.every((value, i) => Math.abs(value - rgba[i]) <= tolerance),
      `${label} at (${x}, ${y}): got ${actual}, expected ${rgba}`);
  }
}

async function assertProject(page, project) {
  assert.deepEqual([project.canvasWidth, project.canvasHeight], [dimensions.width, dimensions.height]);
  assert.deepEqual(project.layers.map(({ name, x, y, width, height, visible, blendMode, maskEnabled }) =>
    [name, x / sx, y / sy, width / sx, height / sy, visible, blendMode, maskEnabled]), [
    ['Base', 0, 0, 20, 14, true, 'normal', false],
    ['Outer/Inner/Masked tint', 4, 3, 8, 6, true, 'multiply', true],
    ['Relative mask', -2, 10, 6, 4, true, 'normal', true],
    ['Disabled mask', 14, 10, 3, 2, true, 'normal', false],
    ['Real raster mask', 17, 10, 3, 3, true, 'normal', true],
    ['Hidden/Nested/Marker', 0, 0, 20, 14, false, 'normal', false],
  ]);
  assert(Math.abs(project.layers[1].opacity - multiplyOpacity) < 1e-9, 'Saved opacity must include both ancestors');
  for (const [index, points] of [
    [1, [[0, 0, 255], [2, 2, 0], [3, 2, 128], [4, 2, 255]]],
    [2, [[2, 0, 255], [4, 0, 0], [2, 3, 0]]],
    [3, [[0, 0, 0]]],
    [4, [[0, 1, 0], [1, 1, 255], [2, 2, 0]]],
  ]) {
    const layer = project.layers[index];
    const mask = await decodePng(page, layer.maskDataUrl);
    assert.deepEqual([mask.width, mask.height], [layer.width, layer.height], layer.name + ' mask dimensions');
    for (const [x, y, alpha] of points) assert.equal(pixelAt(mask, x, y)[3], alpha, layer.name + ' mask alpha');
  }
}

async function verify(name, serverUrl, layered, excessiveDepth) {
  const launch = () => engines[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
    viewport: { width: 1366, height: 850 }, locale: 'en-US', acceptDownloads: true, serviceWorkers: 'block',
  });
  let context = await launch();
  try {
    const errors = [];
    const confirmations = [];
    const openEditor = async () => {
      const editorPage = context.pages()[0] ?? await context.newPage();
      editorPage.setDefaultTimeout(large ? 90000 : 20000);
      editorPage.on('pageerror', error => errors.push(error.message));
      editorPage.on('dialog', async dialog => {
        confirmations.push(dialog.type());
        await dialog.accept();
      });
      await editorPage.goto(serverUrl);
      return editorPage;
    };
    let page = await openEditor();
    const button = (label, area = page) => area.getByRole('button', { name: label, exact: true });
    const top = label => button(label, page.locator('header'));
    const newDialog = () => page.getByRole('dialog', { name: 'New Canvas', exact: true });
    const pick = async (label, file) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), top(label).click()]);
      await chooser.setFiles(file);
    };
    const save = async () => {
      const [file] = await Promise.all([page.waitForEvent('download'), top('Save').click()]);
      return JSON.parse(await readFile(await file.path(), 'utf8'));
    };
    const exportPng = async label => {
      const exportDialog = page.getByRole('dialog', { name: 'Export Image', exact: true });
      const submit = button('Export', exportDialog);
      let stage = 'opening the export dialog';
      let clickCompleted = false;
      let downloadStarted = false;
      let dialogClosed = false;
      try {
        await top('Export').click();
        stage = 'waiting for the export button to be actionable';
        // Establish actionability before the download event timeout begins.
        await submit.click({ trial: true });
        stage = 'submitting the export';
        const [file] = await Promise.all([
          page.waitForEvent('download').then(file => { downloadStarted = true; return file; }),
          submit.click().then(() => { clickCompleted = true; }),
          exportDialog.waitFor({ state: 'hidden' }).then(() => { dialogClosed = true; }),
        ]);
        stage = 'reading the downloaded PNG';
        const bytes = await readFile(await file.path());
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        return 'data:image/png;base64,' + bytes.toString('base64');
      } catch (error) {
        throw new Error(`${name}: ${label} PNG failed while ${stage} ` +
          `(click completed: ${clickCompleted}, download started: ${downloadStarted}, dialog closed: ${dialogClosed})`,
        { cause: error });
      }
    };

    if (!large) {
      // Some engines round translucent channels during canvas export. Compare
      // the merged image with the same pixels from an ordinary editable layer.
      const sample = () => solid(3, 2, [0, 40, 120, 128]);
      const control = writePsdBuffer({
        width: 3, height: 2, children: [{ name: 'Translucent control', imageData: sample() }],
      });
      await pick('Open', { name: 'control.psd', mimeType: psdMimeType, buffer: control });
      await page.getByText('Translucent control', { exact: true }).waitFor();
      const expected = await decodePng(page, await exportPng('translucent control'));
      const controlProject = await save();
      assert.notEqual(controlProject.version, 3, 'A project without clipping must not use version 3');
      const merged = writePsdBuffer({
        width: 3, height: 2, imageData: sample(),
        children: [{ name: 'Empty placeholder' }],
      });
      await pick('Open', { name: 'merged.psd', mimeType: psdMimeType, buffer: merged });
      await page.getByRole('alert').filter({ hasText: 'as one merged image' }).waitFor();
      await page.getByText('Background', { exact: true }).waitFor();
      const background = await save();
      assert.deepEqual(background.layers.map(layer => layer.name), ['Background']);
      const rendered = await decodePng(page, await exportPng('merged fallback'));
      assert.deepEqual([rendered.width, rendered.height], [3, 2]);
      assert.deepEqual(rendered, expected);
      for (let i = 0; i < rendered.pixels.length; i += 4) {
        assert.equal(rendered.pixels[i], 0, 'White matte must not tint red');
        assert.equal(rendered.pixels[i + 3], 128, 'Preserve partial alpha');
      }
      console.log(`${name}: empty PSD layer records fell back to the saved composite`);
    }
    if (!large) {
      const checkFixture = async (name, buffer, layerNames, samples, maskedNames, clippedNames, hiddenNames = []) => {
        await pick('Open', { name: `${name}.psd`, mimeType: psdMimeType, buffer });
        await page.getByText(layerNames[0], { exact: true }).waitFor();
        const original = await save();
        assert.deepEqual(original.layers.map(layer => layer.name), layerNames);
        assert.equal(original.version, 3, `${name}: live clipping uses project version 3`);
        for (const layer of original.layers) {
          assert.equal(layer.visible, !hiddenNames.includes(layer.name), `${layer.name} visibility`);
          assert.equal(layer.maskEnabled, maskedNames.includes(layer.name), `${layer.name} own mask`);
          assert.equal(layer.clipped === true, clippedNames.includes(layer.name), `${layer.name} clipping`);
        }
        if (name === 'clipping') {
          const layer = original.layers.find(item => item.name === 'Masked clipped');
          const mask = await decodePng(page, layer.maskDataUrl);
          assert.deepEqual([mask.width, mask.height], [layer.width, layer.height]);
          for (const [x, y, alpha] of [[0, 1, 0], [1, 1, 255], [3, 1, 0]]) {
            assert.equal(pixelAt(mask, x, y)[3], alpha, `Original clipped mask alpha at ${x},${y}`);
          }
        }
        const first = await decodePng(page, await exportPng(`${name} import`));
        assert.deepEqual([first.width, first.height], [12, 10]);
        for (const [x, y, rgba, label, tolerance = 0] of samples) {
          const actual = pixelAt(first, x, y);
          assert(actual.every((value, i) => Math.abs(value - rgba[i]) <= tolerance),
            `${name}: ${label}: got ${actual}, expected ${rgba}`);
        }
        // Feed each saved result into the next cycle to catch cumulative
        // premultiplication loss. Keep embedded PNG bytes out of failure logs.
        let project = original;
        const cycles = name === 'translucent-clipping' ? 3 : 1;
        for (let cycle = 1; cycle <= cycles; cycle++) {
          await top('New').click();
          await button('Create', newDialog()).click();
          await page.getByText(layerNames[0], { exact: true }).waitFor({ state: 'hidden' });
          await pick('Load', { name: `${name}.json`, mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(project)) });
          await page.getByText(layerNames[0], { exact: true }).waitFor();
          project = await save();
          assert.equal(project.version, 3);
          assert.equal(project.activeLayerId, original.activeLayerId);
          assert.equal(project.layers.length, original.layers.length);
          for (let i = 0; i < project.layers.length; i++) {
            const { dataUrl, maskDataUrl, ...metadata } = project.layers[i];
            const { dataUrl: pixels, maskDataUrl: mask, ...expectedMetadata } = original.layers[i];
            assert.deepEqual(metadata, expectedMetadata);
            // The uniform translucent sample must stay byte-stable in the
            // same engine. A second canvas decode can hide lost color levels.
            if (cycles > 1) assert(dataUrl === pixels, `Translucent layer ${i} changed on reload ${cycle}`);
            for (const [actual, expected] of [[dataUrl, pixels], [maskDataUrl, mask]]) {
              if (actual === expected) continue;
              assert(actual && expected, `${name}: layer ${i} image missing on reload ${cycle}`);
              assert.deepEqual(await decodePng(page, actual), await decodePng(page, expected),
                `${name}: layer ${i} pixels changed on reload ${cycle}`);
            }
          }
        }
        assert.deepEqual(await decodePng(page, await exportPng(`${name} reload`)), first, `${name}: composite survives ${cycles} reloads`);
        if (name === 'vector') {
          await page.getByText('Vector clipped', { exact: true }).click();
          const toggle = button('Clip to layer below');
          assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
          await toggle.press('Space');
          assert.equal((await save()).version, 1, 'Releasing the last clip restores legacy file compatibility');
          assert.deepEqual(pixelAt(await decodePng(page, await exportPng('vector clipping released')), 1, 4), [240, 200, 0, 255]);
          await top('Undo').click();
          assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
          assert.deepEqual(await decodePng(page, await exportPng('vector clipping undone')), first, 'Undo restores clipping');
        }
      };
      const blue = [20, 40, 100, 255];
      await checkFixture('clipping', clippingFixture(), [
        'Clipping background', 'Offset base', 'First clipped', 'Masked clipped',
        'Hidden base', 'Hidden base clipped', 'Separate group/Orphan clipped',
      ], [
        [0, 0, blue, 'outside base'], [2, 3, blue, 'transparent base'],
        [3, 3, blue, 'masked base'], [4, 3, [240, 200, 0, 255], 'both clipping and offset mask'],
        [6, 3, [0, 180, 0, 255], 'second mask excludes first sibling'],
        [8, 3, blue, 'outside offset base'], [1, 7, blue, 'hidden base'],
        [9, 7, blue, 'orphan in separate group'],
      ], ['Offset base', 'Masked clipped'], ['First clipped', 'Masked clipped', 'Hidden base clipped'],
      ['Hidden base', 'Separate group/Orphan clipped']);
      await checkFixture('vector', vectorFixture(), [
        'Vector background', 'Vector rectangle', 'Vector clipped',
      ], [
        [1, 4, blue, 'outside vector path'], [4, 4, [240, 200, 0, 255], 'clipped over vector'],
        [7, 4, [0, 180, 0, 255], 'inside vector path'], [10, 4, blue, 'outside vector bounds'],
      ], [], ['Vector clipped']);
      await checkFixture('translucent-clipping', translucentClippingFixture(), [
        'Translucent normal base', 'Half opacity clipped',
      ], [[5, 5, [100, 0, 100, 128], 'clipped color preserves base alpha', 3]],
      [], ['Half opacity clipped']);
      await checkFixture('multiply-clipping', translucentClippingFixture('multiply'), [
        'Translucent multiply base', 'Half opacity clipped',
      ], [[5, 5, [100, 0, 0, 128], 'multiply preserves base alpha', 3]],
      [], ['Half opacity clipped']);

      // Start advanced fixtures without earlier autosaves or download history.
      // Keep the original long sequence available for diagnosing timeouts.
      if (!singleSession) {
        await context.close();
        context = await launch();
        page = await openEditor();
      }
      const checkAdvanced = async (fixtureName, buffer, layerNames, version, samples, checkState, checkPixels = () => {}) => {
        const firstLayer = page.getByText(layerNames[0], { exact: true }).first();
        await pick('Open', { name: `${fixtureName}.psd`, mimeType: psdMimeType, buffer });
        await firstLayer.waitFor();
        const original = await save();
        assert.equal(original.version, version, `${fixtureName}: project version`);
        assert.deepEqual(original.layers.map(layer => layer.name), layerNames);
        await checkState(original);
        const exported = await decodePng(page, await exportPng(`${fixtureName} import`));
        for (const [x, y, expected, label, tolerance = 0] of samples) {
          const actual = pixelAt(exported, x, y);
          assert(actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance),
            `${fixtureName}: ${label}: got ${actual}, expected ${expected}`);
        }
        await checkPixels(exported, original);
        await top('New').click();
        await button('Create', newDialog()).click();
        await firstLayer.waitFor({ state: 'hidden' });
        await pick('Load', { name: `${fixtureName}.json`, mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(original)) });
        await firstLayer.waitFor();
        const reloaded = await save();
        assert.equal(reloaded.version, version);
        assert.equal(reloaded.layers.length, original.layers.length);
        for (let i = 0; i < original.layers.length; i++) {
          const { dataUrl, maskDataUrl, ...metadata } = reloaded.layers[i];
          const { dataUrl: pixels, maskDataUrl: mask, ...expectedMetadata } = original.layers[i];
          assert.deepEqual(metadata, expectedMetadata, `${fixtureName}: layer ${i} metadata`);
          for (const [actual, expected] of [[dataUrl, pixels], [maskDataUrl, mask]]) {
            if (actual === expected) continue;
            assert(actual && expected, `${fixtureName}: layer ${i} missing image`);
            assert.deepEqual(await decodePng(page, actual), await decodePng(page, expected),
              `${fixtureName}: layer ${i} pixels`);
          }
        }
        await checkState(reloaded);
        assert.deepEqual(await decodePng(page, await exportPng(`${fixtureName} reload`)), exported, `${fixtureName}: reload composite`);
      };
      await checkAdvanced('group-masks', groupMasksFixture(), [
        'Group background', 'Outer mask/Inner mask/Masked child', 'Outer mask/Inner mask/Default child',
        'Outer mask/Outer default', 'Disabled group/Visible child', 'Hidden group/Hidden child',
      ], 1, [
        [2, 3, blue, 'outer black mask'], [4, 3, blue, 'child mask excludes inner mask'],
        [5, 3, [220, 30, 30, 255], 'own and both parent masks overlap'],
        [7, 3, blue, 'inner default is black'], [8, 2, blue, 'nested default fill is black'],
        [9, 4, [220, 30, 30, 255], 'outer default fill is white'],
        [0, 7, [0, 180, 0, 255], 'disabled group mask'], [3, 7, blue, 'hidden group'],
      ], async project => {
        const child = project.layers[1];
        assert.equal(child.maskEnabled, true, 'combined child mask enabled');
        assert.equal(project.layers[5].visible, false, 'hidden parent hides child');
        const mask = await decodePng(page, child.maskDataUrl);
        for (const [x, y, alpha] of [[1, 2, 0], [3, 2, 0], [4, 2, 255], [6, 2, 0]]) {
          assert.equal(pixelAt(mask, x, y)[3], alpha, `group mask at ${x},${y}`);
        }
      });
      await checkAdvanced('overlapping-soft-mask', overlapMaskFixture(), [
        'Soft group/Red', 'Soft group/Green', 'Soft group/Blue', 'Soft group/Cover',
      ], 1, [
        [1, 2, [255, 0, 0, 255], 'default outside group mask'],
        [2, 2, [255, 0, 0, 128], 'single masked layer', 1],
        [3, 2, [127, 128, 0, 128], 'intersect child and group masks once', 3],
        [4, 2, [63, 64, 128, 128], 'three overlapping layers', 3],
        [6, 2, [255, 255, 255, 128], 'opaque upper paint obscures lower siblings', 1],
      ], async project => {
        assert(project.layers.every(layer => layer.maskEnabled && !layer.clipped));
        const bottom = project.layers[0];
        const mask = await decodePng(page, bottom.maskDataUrl);
        assert.equal(pixelAt(mask, 5, 2)[3], 0);
        assert.deepEqual(pixelAt(await decodePng(page, bottom.dataUrl), 5, 2), [255, 0, 0, 255]);
      });
      await checkAdvanced('translucent-group-mask', translucentGroupMaskFixture(), [
        'Blue backdrop', 'Translucent Normal/Red', 'Translucent Normal/Green',
        'Translucent Pass Through/Red', 'Translucent Pass Through/Green',
      ], 1, [], async project => {
        for (const [red, green] of [project.layers.slice(1, 3), project.layers.slice(3, 5)]) {
          assert([red, green].every(layer => layer.visible && layer.maskEnabled && !layer.clipped));
          assert.equal(red.opacity, 128 / 255);
          assert.equal(green.opacity, 128 / 255);
          assert.deepEqual(pixelAt(await decodePng(page, red.dataUrl), 0, 0), [255, 0, 0, 255]);
          assert.deepEqual(pixelAt(await decodePng(page, green.dataUrl), 0, 0), [0, 255, 0, 255]);
          const lowerMask = await decodePng(page, red.maskDataUrl);
          assert.deepEqual([0, 1, 2, 3].map(x => pixelAt(lowerMask, x, 1)[3]), [73, 170, 0, 0]);
          const childMask = await decodePng(page, green.maskDataUrl);
          assert.deepEqual([0, 1, 2, 3].map(x => pixelAt(childMask, x, 1)[3]), [64, 128, 0, 0]);
        }
      }, exported => {
        // Composite the red and green children first. Half coverage on green
        // yields equal red/green contributions. Attenuate once by group mask
        // and opacity, then composite over either transparency or blue.
        for (const left of [1, 7]) for (const [x, y, expected] of [
          [0, 2, [32, 32, 0, 64]], [1, 2, [64, 64, 0, 128]],
          [2, 2, [0, 0, 0, 0]], [3, 2, [0, 0, 0, 0]],
          [0, 4, [32, 32, 191, 255]], [1, 4, [64, 64, 127, 255]],
          [2, 4, [0, 0, 255, 255]], [3, 4, [0, 0, 255, 255]],
        ]) {
          const pixel = pixelAt(exported, left + x, y);
          // Canvas can round a partial overlap by one byte between draws.
          const tolerance = expected[3] === 0 || expected[3] === 255 ? 0 : 1;
          assert(Math.abs(pixel[3] - expected[3]) <= tolerance,
            `translucent group alpha at ${left + x},${y}: ${pixel[3]}, expected ${expected[3]}`);
          const premultiplied = pixel.slice(0, 3).map(value => Math.round(value * pixel[3] / 255));
          // At quarter coverage WebKit can lose a step on each masked draw.
          const colorTolerance = x >= 2 ? 0 : expected[3] === 64 ? 2 : 1;
          assert(premultiplied.every((value, i) => Math.abs(value - expected[i]) <= colorTolerance),
            `translucent group color at ${left + x},${y}: ${premultiplied}, expected ${expected.slice(0, 3)}`);
        }
      });
      await checkAdvanced('color-modes', colorModesFixture(), ['Mode background', 'Lighter', 'Darker'], 3, [
        [2, 4, [200, 20, 20, 255], 'lighter selects whole backdrop color'],
        [8, 4, [30, 100, 100, 255], 'darker selects whole source color'],
      ], async project => {
        assert.equal(project.layers[1].blendMode, 'lighter-color');
        assert.equal(project.layers[2].blendMode, 'darker-color');
      });
      await checkAdvanced('blend-backdrop', backdropFixture(), [
        'White backdrop', 'Pass/Red', 'Green', 'Second pass/Red', 'Normal paint', 'Hidden clip',
      ], 3, [
        [2, 1, [0, 255, 255, 255], 'lighter compares against cyan after exclusion'],
        [8, 1, [0, 255, 0, 255], 'equal totals select the clipped source'],
        [8, 8, [255, 0, 0, 255], 'uncovered base retains its color'],
        [2, 8, [0, 255, 0, 255], 'pass-through stays active with a hidden color clip'],
      ], async project => {
        assert.equal(project.layers[1].clippingPassThrough, true);
        assert.equal(project.layers[2].clipped, true);
      });
      await checkAdvanced('gradient-overlay', gradientFixture(), [
        'Gradient background', 'Gradient base', 'Gradient existing clip', 'Gradient base / Gradient',
      ], 3, [
        [0, 0, blue, 'outside base'],
        [2, 4, [196, 10, 25, 255], 'gradient left over clipped stack', 4],
        [9, 4, [5, 10, 216, 255], 'gradient right over clipped stack', 4],
      ], async project => {
        assert(project.layers[1].opacity > 0.74 && project.layers[1].opacity < 0.76);
        assert.equal(project.layers[2].clipped, true);
        assert.equal(project.layers[3].clipped, true);
        assert.equal(project.layers[3].visible, true);
      });
      await checkAdvanced('adjustment-effects', adjustmentAndEffectsFixture(), [
        'Adjustment base', 'Brighten', 'Effects base / Shadow', 'Effects base / Stroke', 'Effects base',
      ], 3, [
        [2, 1, [255, 255, 255, 64], 'white and partial base alpha preserved', 2],
        [5, 1, [0, 0, 0, 0], 'outside all paint'],
        [6, 3, [255, 255, 255, 255], 'outside solid stroke'],
        [7, 3, [200, 30, 30, 255], 'base over its effects'],
        [7, 6, [0, 0, 0, 128], 'shadow shifted down by three pixels', 2],
      ], async project => {
        const [base, adjustment, shadow, stroke, effectBase] = project.layers;
        assert(base.opacity > 0.49 && base.opacity < 0.51);
        assert(adjustment.opacity > 0.49 && adjustment.opacity < 0.51);
        assert.equal(adjustment.clipped, true);
        assert.equal(adjustment.maskEnabled, false);
        assert.equal(shadow.blendMode, 'multiply');
        assert.equal(stroke.blendMode, 'normal');
        assert([base, adjustment, shadow, stroke, effectBase].every(layer => layer.visible));
      }, async (image, project) => {
        const gray = pixelAt(image, 0, 1);
        const basePixel = pixelAt(await decodePng(page, project.layers[0].dataUrl), 0, 1);
        const overlayPixel = pixelAt(await decodePng(page, project.layers[1].dataUrl), 0, 1);
        assert.equal(overlayPixel[3], 255, 'adjustment overlay must not apply base alpha twice');
        assert(gray[0] > 100 && gray[0] < 255, `brightness must raise middle gray: ${gray}`);
        for (let channel = 0; channel < 3; channel++) {
          const expected = (basePixel[channel] + overlayPixel[channel]) / 2;
          assert(Math.abs(gray[channel] - expected) <= 2,
            `adjustment opacity must apply once: got ${gray[channel]}, expected ${expected}`);
        }
        assert(Math.abs(gray[3] - 64) <= 2, `base alpha and opacity applied once: ${gray}`);
      });
      await checkAdvanced('curves-hue-clips', curvesAndHueFixture(), [
        'Curve base', 'Invert curve', 'Hue base', 'Rotate hue',
      ], 3, [
        [5, 1, [0, 0, 0, 0], 'adjustments do not paint outside their bases'],
      ], async project => {
        const [curveBase, curve, hueBase, hue] = project.layers;
        assert([curveBase, curve, hueBase, hue].every(layer => layer.visible));
        assert.equal(curve.clipped, true);
        assert.equal(hue.clipped, true);
        assert.equal(curve.maskEnabled, false);
        assert.equal(hue.maskEnabled, false);
        for (const layer of [curveBase, hueBase, hue]) {
          assert(layer.opacity > 0.49 && layer.opacity < 0.51, `${layer.name} opacity`);
        }
        assert.deepEqual(pixelAt(await decodePng(page, curve.dataUrl), 0, 1), [215, 175, 135, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, hue.dataUrl), 0, 1), [0, 255, 0, 255]);
      }, exported => {
        // Compare translucent colors in the premultiplied byte space used by
        // canvas. At alpha 64 one stored step spans four straight RGB levels.
        for (const [x, rgb] of [[1, [215, 175, 135]], [8, [127, 128, 0]]]) {
          const pixel = pixelAt(exported, x, 1);
          assert.equal(pixel[3], 64, 'apply base opacity and coverage exactly once');
          const premultiply = value => Math.round(value * pixel[3] / 255);
          assert(rgb.every((value, i) => Math.abs(premultiply(pixel[i]) - premultiply(value)) <= 1),
            `clipped adjustment at x=${x} produced ${pixel}, expected ${rgb} at alpha 64`);
        }
      });
      await checkAdvanced('stacked-masked-center-stroke', stackedMasksAndCenterStrokeFixture(), [
        'Stack base', 'Masked invert', 'Stack hue', 'Centered source', 'Centered source / Stroke',
      ], 3, [
        [0, 0, [0, 0, 0, 0], 'outside all paint'],
        [7, 6, [255, 255, 255, 255], 'center stroke extends outside'],
        [8, 6, [255, 255, 255, 255], 'center stroke overlaps inside'],
        [9, 6, [200, 30, 30, 255], 'source center remains visible'],
      ], async project => {
        const [base, invert, hue, source, stroke] = project.layers;
        assert([base, invert, hue, source, stroke].every(layer => layer.visible));
        assert.equal(invert.clipped, true);
        assert.equal(hue.clipped, true);
        assert.equal(invert.maskEnabled, true);
        assert.equal(hue.maskEnabled, false);
        assert(base.opacity > 0.49 && base.opacity < 0.51);
        const mask = await decodePng(page, invert.maskDataUrl);
        assert.deepEqual([0, 2, 3, 4, 5].map(x => pixelAt(mask, x, 1)[3]), [255, 255, 128, 0, 255],
          'offset editable mask retains full, half, zero and default values');
        const original = await decodePng(page, source.dataUrl);
        assert.deepEqual(pixelAt(original, 0, 1), [200, 30, 30, 255], 'stroke preserves original paint');
        assert.deepEqual(pixelAt(original, 1, 1), [200, 30, 30, 255]);
        const paint = await decodePng(page, hue.dataUrl);
        for (const [x, rgb] of [[0, [255, 0, 255]], [2, [255, 0, 255]], [3, [127, 128, 128]],
          [4, [0, 255, 0]], [5, [255, 0, 255]]]) {
          const actual = pixelAt(paint, x, 1);
          assert.equal(actual[3], 255, 'stack overlay coverage stays opaque');
          assert(rgb.every((value, i) => Math.abs(actual[i] - value) <= 2),
            `hue must consume masked preceding result at x=${x}: ${actual}`);
        }
      }, exported => {
        for (const [x, rgb] of [[1, [255, 0, 255]], [3, [255, 0, 255]], [4, [127, 128, 128]],
          [5, [0, 255, 0]], [6, [255, 0, 255]]]) {
          const pixel = pixelAt(exported, x, 2);
          assert.equal(pixel[3], 64, 'stack applies base alpha and opacity once');
          const premultiply = value => Math.round(value * pixel[3] / 255);
          assert(rgb.every((value, i) => Math.abs(premultiply(pixel[i]) - premultiply(value)) <= 1),
            `masked adjustment stack at x=${x}: ${pixel}`);
        }
      });
      await checkAdvanced('document-adjustments', documentAdjustmentsFixture(), [
        'Document red', 'Offset blue', 'Document invert', 'Document hue',
      ], 1, [
        [1, 3, [0, 255, 0, 255], 'default mask leaves red for hue rotation'],
        [3, 3, [127, 128, 128, 255], 'masked half inversion on lower red', 2],
        [4, 3, [128, 128, 127, 255], 'masked half inversion on offset blue', 2],
        [5, 3, [255, 0, 0, 255], 'zero mask rotates blue to red'],
        [6, 3, [255, 0, 0, 255], 'default mask applies outside mask bounds'],
      ], async project => {
        const [red, blueLayer, invert, hue] = project.layers;
        assert([red, blueLayer, invert, hue].every(layer => layer.visible && layer.clipped !== true));
        assert(invert.opacity > 0.49 && invert.opacity < 0.51);
        assert.equal(invert.maskEnabled, true);
        const mask = await decodePng(page, invert.maskDataUrl);
        assert.deepEqual([2, 3, 4, 5, 6].map(x => pixelAt(mask, x, 3)[3]), [0, 255, 255, 0, 0]);
        assert.deepEqual(pixelAt(await decodePng(page, red.dataUrl), 1, 3), [255, 0, 0, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, blueLayer.dataUrl), 0, 0), [0, 0, 255, 255]);
      });
      await checkAdvanced('clipped-document-adjustment', writePsdBuffer({ width: 12, height: 10, children: [
        { name: 'Red', imageData: solid(12, 10, [255, 0, 0]) },
        { name: 'Invert', adjustment: { type: 'curves', rgb: [{ input: 0, output: 255 }, { input: 255, output: 0 }] },
          mask: { disabled: true, imageData: solid(12, 10, [0, 0, 0]) } },
        { name: 'Rotate', clipping: true, adjustment: { type: 'hue/saturation',
          master: { a: 0, b: 0, c: 0, d: 0, hue: 120, saturation: 0, lightness: 0 } } },
        { name: 'Neutral', adjustment: { type: 'brightness/contrast', brightness: 0, contrast: 0 } },
        { name: 'Final', clipping: true,
          adjustment: { type: 'curves', rgb: [{ input: 0, output: 255 }, { input: 255, output: 0 }] } },
      ] }), ['Red', 'Invert', 'Rotate', 'Neutral', 'Final'], 3, [
        [2, 3, [0, 255, 0, 255], 'a neutral adjustment can carry a clipped invert'],
      ], async project => {
        const [, invert, rotate, neutral, final] = project.layers;
        assert.equal(invert.maskEnabled, false);
        assert(invert.maskDataUrl);
        assert.equal(rotate.clipped, true);
        assert.equal(final.clipped, true);
        assert.deepEqual(pixelAt(await decodePng(page, neutral.dataUrl), 2, 3), [255, 0, 255, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, invert.dataUrl), 2, 3), [0, 255, 255, 255]);
      });
      await checkAdvanced('translucent-document-adjustments', documentAdjustmentsFixture(true), [
        'Document red', 'Offset blue',
      ], 1, [
        [1, 3, [255, 0, 0, 128], 'translucent source stays intact'],
        [4, 3, [0, 0, 255, 255], 'offset upper paint stays intact'],
      ], async project => {
        assert(project.layers.every(layer => layer.visible && layer.clipped !== true));
        assert.deepEqual(pixelAt(await decodePng(page, project.layers[0].dataUrl), 1, 3), [255, 0, 0, 128]);
        assert.deepEqual(pixelAt(await decodePng(page, project.layers[1].dataUrl), 0, 0), [0, 0, 255, 255]);
      });
      await checkAdvanced('inside-stroke-colorize', insideStrokeAndColorizeFixture(), [
        'Colorize gray', 'Red colorize', 'Inside source', 'Inside source / Stroke',
      ], 3, [
        [2, 2, [255, 1, 1, 255], 'colorize produces saturated red', 2],
        [6, 5, [0, 0, 0, 0], 'inside stroke does not extend outside'],
        [7, 5, [255, 255, 255, 255], 'inside stroke covers source edge'],
        [8, 5, [20, 40, 100, 255], 'inside stroke preserves source interior'],
      ], async project => {
        const [gray, colorize, source, stroke] = project.layers;
        assert([gray, colorize, source, stroke].every(layer => layer.visible));
        assert.equal(colorize.clipped, true);
        assert.equal(stroke.clipped, true, 'inside stroke is clipped to its paint base');
        assert.deepEqual(pixelAt(await decodePng(page, gray.dataUrl), 1, 1), [128, 128, 128, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, source.dataUrl), 0, 1), [20, 40, 100, 255]);
        const color = pixelAt(await decodePng(page, colorize.dataUrl), 1, 1);
        assert(color.every((v, i) => Math.abs(v - [255, 1, 1, 255][i]) <= 2), `colorize pixels ${color}`);
      });
      await checkAdvanced('nested-soft-masks', nestedSoftMasksFixture(), [
        'White paper', 'Soft outer/Outer green', 'Soft outer/Soft inner/Lower red', 'Soft outer/Soft inner/Upper blue',
      ], 1, [
        [0, 2, [127, 255, 127, 255], 'outer-only green at half coverage', 2],
        [2, 2, [255, 191, 191, 255], 'inner-only red at quarter coverage', 2],
        [4, 2, [191, 191, 255, 255], 'overlap shows blue at quarter coverage without red leak', 2],
        [8, 2, [191, 191, 255, 255], 'inner-only blue at quarter coverage', 2],
        [10, 2, [255, 255, 255, 255], 'outside groups remains white'],
      ], async project => {
        const [, green, red, blueLayer] = project.layers;
        for (const layer of [green, red, blueLayer]) assert.equal(layer.maskEnabled, true, `${layer.name} editable mask`);
        assert.deepEqual(pixelAt(await decodePng(page, green.dataUrl), 0, 0), [0, 255, 0, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, red.dataUrl), 0, 0), [255, 0, 0, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, blueLayer.dataUrl), 0, 0), [0, 0, 255, 255]);
        const greenMask = await decodePng(page, green.maskDataUrl);
        const redMask = await decodePng(page, red.maskDataUrl);
        const blueMask = await decodePng(page, blueLayer.maskDataUrl);
        assert(Math.abs(pixelAt(greenMask, 0, 1)[3] - 128) <= 1, 'outer mask coverage');
        assert(Math.abs(pixelAt(redMask, 0, 1)[3] - 64) <= 1, 'nested mask coverage');
        assert(Math.abs(pixelAt(blueMask, 0, 1)[3] - 64) <= 1, 'overlapping upper mask coverage');
      });
      await checkAdvanced('pass-through-adjustment', passThroughAdjustmentFixture(), [
        'Group backdrop', 'Pass group/Masked group invert', 'Pass group/Group foreground',
      ], 1, [
        [1, 3, [255, 0, 0, 255], 'mask default preserves the backdrop'],
        [3, 3, [0, 255, 255, 255], 'masked group adjustment inverts backdrop'],
        [5, 3, [0, 0, 255, 255], 'offset foreground paints over adjustment'],
        [8, 3, [255, 0, 0, 255], 'outside mask remains original'],
      ], async project => {
        const [backdrop, invert, foreground] = project.layers;
        assert([backdrop, invert, foreground].every(layer => layer.visible && layer.clipped !== true));
        assert.equal(invert.maskEnabled, true);
        assert.deepEqual(pixelAt(await decodePng(page, backdrop.dataUrl), 3, 3), [255, 0, 0, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, foreground.dataUrl), 0, 0), [0, 0, 255, 255]);
        const mask = await decodePng(page, invert.maskDataUrl);
        assert.deepEqual([2, 3, 6, 7].map(x => pixelAt(mask, x, 3)[3]), [0, 255, 255, 0]);
      });
      await checkAdvanced('isolated-group', isolatedGroupFixture(), [
        'Isolated group/Isolated base', 'Isolated group/Isolated invert', 'Isolated group/Isolated black',
      ], 3, [
        [1, 2, [0, 0, 0, 0], 'transparent base remains transparent'],
        [8, 2, [0, 127, 127, 255], 'inverted opaque base under half black', 2],
      ], async project => {
        const [base, invert, black] = project.layers;
        assert([base, invert, black].every(layer => layer.visible));
        assert.equal(invert.clipped, true);
        assert.equal(black.clipped, true);
        assert(black.opacity > 0.49 && black.opacity < 0.51);
        assert.deepEqual(pixelAt(await decodePng(page, base.dataUrl), 8, 2), [255, 0, 0, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, invert.dataUrl), 8, 2), [0, 255, 255, 255]);
      }, image => {
        const pixel = pixelAt(image, 4, 2);
        assert.equal(pixel[3], 128, 'isolated group applies partial coverage once');
        const premultiply = value => Math.round(value * pixel[3] / 255);
        assert([0, 127, 127].every((value, i) => Math.abs(premultiply(pixel[i]) - premultiply(value)) <= 1),
          `isolated group partial composite: ${pixel}`);
      });
      await checkAdvanced('exposure-offset', exposureFixture(), [
        'Exposure gray', 'Offset exposure',
      ], 3, [
        [5, 5, [134, 134, 134, 255], 'offset-only exposure', 2],
      ], async project => {
        const [base, exposure] = project.layers;
        assert(base.visible && exposure.visible);
        assert.equal(exposure.clipped, true);
        assert.equal(exposure.maskEnabled, false);
        assert.deepEqual(pixelAt(await decodePng(page, base.dataUrl), 5, 5), [76, 76, 76, 255]);
        const actual = pixelAt(await decodePng(page, exposure.dataUrl), 5, 5);
        assert(actual.every((value, i) => Math.abs(value - [134, 134, 134, 255][i]) <= 2),
          `offset exposure pixels: ${actual}`);
      });
      // Compare untouched partial-alpha color through the same export and
      // PNG decoder. Firefox can round straight RGB at each canvas boundary.
      await pick('Open', { name: 'screen-control.psd', mimeType: psdMimeType, buffer: screenGroupSnapshotFixture(true) });
      await page.getByText('Screen control', { exact: true }).waitFor();
      const untouched = pixelAt(await decodePng(page, await exportPng('screen control')), 10, 2);
      assert.equal(untouched[3], 128);
      await checkAdvanced('screen-group-snapshot', screenGroupSnapshotFixture(), [
        'Screen backdrop', 'Screen group/Nested normal/Red half', 'Screen group/Blue paint', 'Screen group / Composite',
      ], 1, [
        [10, 2, untouched, 'unchanged partial-alpha backdrop outside group'],
        [5, 2, [255, 255, 48, 255], 'screen group over partial backdrop', 2],
      ], async project => {
        const [backdrop, red, blueLayer, snapshot] = project.layers;
        assert(backdrop.visible && !red.visible && !blueLayer.visible && snapshot.visible);
        assert.equal(snapshot.blendMode, 'screen');
        assert.deepEqual([snapshot.width, snapshot.height], [12, 10]);
        assert.deepEqual(pixelAt(await decodePng(page, red.dataUrl), 0, 0), [255, 0, 0, 128]);
        assert.deepEqual(pixelAt(await decodePng(page, blueLayer.dataUrl), 0, 0), [0, 0, 255, 255]);
        const pixels = await decodePng(page, snapshot.dataUrl);
        assert.deepEqual(pixelAt(pixels, 1, 2), [255, 0, 0, 128], 'both inversions preserve half-alpha red');
        assert.deepEqual(pixelAt(pixels, 5, 2), [255, 255, 0, 255], 'second inversion affects blue paint');
      });
      await checkAdvanced('masked-subgroup-snapshot', maskedSubgroupSnapshotFixture(), [
        'Normal group/Under red', 'Normal group/Pass masked/Over blue', 'Normal group / Composite',
      ], 1, [
        [1, 2, [255, 0, 0, 255], 'unmasked base'],
        [5, 2, [255, 128, 0, 255], 'masked inverted upper paint over red', 2],
        [9, 2, [255, 255, 0, 128], 'masked subgroup paint over transparency', 2],
        [11, 2, [0, 0, 0, 0], 'outside group'],
      ], async project => {
        const [red, blueLayer, snapshot] = project.layers;
        assert(!red.visible && !blueLayer.visible && snapshot.visible);
        assert.equal(snapshot.blendMode, 'normal');
        assert.equal(blueLayer.maskEnabled, true, 'projected subgroup mask remains editable');
        assert.deepEqual(pixelAt(await decodePng(page, red.dataUrl), 0, 0), [255, 0, 0, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, blueLayer.dataUrl), 0, 0), [0, 0, 255, 255]);
        const mask = await decodePng(page, blueLayer.maskDataUrl);
        assert.equal(pixelAt(mask, 0, 0)[3], 128);
      });
      await checkAdvanced('clipped-double-stroke', clippedDoubleStrokeFixture(), [
        'Stroke base', 'Rectangle / Stroke', 'Rectangle', 'Rectangle / Stroke',
      ], 3, [
        [0, 4, [0, 0, 0, 0], 'outside base'],
        [1, 4, [180, 30, 30, 255], 'uncovered base'],
        [2, 4, [255, 255, 255, 255], 'outside stroke'],
        [3, 4, [0, 0, 255, 255], 'inside stroke'],
        [4, 4, [0, 180, 0, 255], 'rectangle interior'],
      ], async project => {
        const [base, outside, rectangle, inside] = project.layers;
        assert([base, outside, rectangle, inside].every(layer => layer.visible));
        assert([outside, rectangle, inside].every(layer => layer.clipped === true));
        assert.deepEqual(pixelAt(await decodePng(page, base.dataUrl), 0, 0), [180, 30, 30, 255]);
        assert.deepEqual(pixelAt(await decodePng(page, rectangle.dataUrl), 0, 2), [0, 180, 0, 255]);
      });
      for (const inset of [false, true]) {
        const { buffer, names: [baseName, childName, laterName], child } = clippedColorOverlayFixture(inset);
        const overlayName = childName + ' / Color Overlay';
        const layerNames = [baseName, childName, overlayName, ...(inset ? [childName + ' / Stroke'] : []), laterName];
        const overlay = [0, 0, 255, 255];
        const stroke = [255, 255, 0, 255];
        const red = [255, 0, 0, 255];
        const clear = [0, 0, 0, 0];
        await checkAdvanced(inset ? 'clipped-overlay-with-inset' : 'clipped-color-overlay', buffer, layerNames, 3, [
          [1, 6, clear, 'outside the offset parent'],
          [2, 7, red, 'the mask defaults to white outside its own bounds'],
          [6, 5, clear, 'the parent mask hole clips all the generated paint'],
          [5, 7, inset ? stroke : overlay, 'the inset covers the second inner pixel'],
          [6, 7, overlay, 'the third inner pixel keeps the overlay'],
          [11, 8, red, 'transparent child pixels leave the parent paint visible'],
          [5, 8, [255, 0, 255, 255], 'the later authored clip is above both effects'],
        ], async project => {
          const [base, source, effect] = project.layers;
          assert(!base.clipped && base.maskEnabled && base.maskDataUrl);
          assert.deepEqual([base.x, base.y, source.x, source.y], [2, 2, 4, 3]);
          assert(project.layers.slice(1).every(layer => layer.clipped && layer.visible && layer.opacity === 1 && layer.blendMode === 'normal'));
          const mask = await decodePng(page, base.maskDataUrl);
          assert.equal(pixelAt(mask, 4, 3)[3], 0, 'Editable parent mask hole');
          assert.equal(pixelAt(mask, 5, 4)[3], 128, 'Editable parent mask retains partial alpha');
          assert.deepEqual((await decodePng(page, source.dataUrl)).pixels, [...child.data], 'Original clipped paint');
          const effectPaint = await decodePng(page, effect.dataUrl);
          assert.deepEqual(pixelAt(effectPaint, 7 - effect.x, 6 - effect.y), overlay, 'Editable overlay independent of the parent mask');
          assert.deepEqual(pixelAt(effectPaint, 11 - effect.x, 8 - effect.y), clear, 'The overlay preserves the child hole');
          if (inset) {
            const insetLayer = project.layers[3];
            const insetPaint = await decodePng(page, insetLayer.dataUrl);
            assert.deepEqual(pixelAt(insetPaint, 5 - insetLayer.x, 7 - insetLayer.y), stroke, 'Editable two-pixel inset');
          }
        }, exported => {
          checkRasterPixel(pixelAt(exported, 7, 6), [0, 0, 255, 128], 'Overlay preserves the partial parent alpha');
          checkRasterPixel(pixelAt(exported, 4, 6), [...(inset ? stroke : overlay).slice(0, 3), 128],
            'The edge paint preserves the partial parent alpha');
        });
      }
      const borders = clippedVectorBordersFixture();
      const parentRed = [255, 0, 0, 255];
      const childBlue = [0, 0, 255, 255];
      const insetYellow = [255, 255, 0, 255];
      const darkOverlay = [8, 24, 80, 255];
      const clearBorder = [0, 0, 0, 0];
      await checkAdvanced('clipped-vector-borders', borders.buffer, [
        'Parent', 'Child', 'Child / Color Overlay', 'Child / Stroke', 'Parent / Vector Stroke',
      ], 3, [
        [1, 12, clearBorder, 'transparent parent padding'],
        [7, 12, [180, 180, 180, 255], 'transparent child padding leaves the parent paint'],
        [20, 12, clearBorder, 'the child clips to the parent'],
        [9, 12, insetYellow, 'the two-pixel inset covers the baked child border'],
        [10, 12, childBlue, 'the baked child border survives the color overlay'],
        [11, 12, childBlue, 'all four pixels of the baked child border are retained'],
        [12, 12, darkOverlay, 'the color overlay covers the child fill'],
        [16, 12, parentRed, 'the parent vector border covers the child overlay'],
        [10, 6, parentRed, 'the parent vector border covers the baked child border'],
        [9, 5, parentRed, 'the parent vector border covers the child inset'],
        [9, 6, clearBorder, 'the parent mask hole clips all the generated paint'],
      ], async project => {
        const [parent, child, overlay, inset, vector] = project.layers;
        assert(!parent.clipped && parent.maskEnabled && parent.maskDataUrl);
        assert(project.layers.slice(1).every(layer => layer.clipped && layer.visible && layer.opacity === 1 && layer.blendMode === 'normal'));
        for (const [layer, source] of [[parent, borders.parent], [child, borders.child]]) {
          assert.deepEqual([layer.x, layer.y, layer.width, layer.height], [source.left, source.top, source.imageData.width, source.imageData.height]);
          const actual = await decodePng(page, layer.dataUrl);
          assert.deepEqual(actual.pixels, [...source.imageData.data], 'Original baked raster paint');
        }
        const mask = await decodePng(page, parent.maskDataUrl);
        assert.equal(pixelAt(mask, 9 - parent.x, 6 - parent.y)[3], 0, 'Editable parent mask hole');
        const overlayPaint = await decodePng(page, overlay.dataUrl);
        assert.deepEqual(pixelAt(overlayPaint, 10 - overlay.x, 12 - overlay.y), clearBorder, 'The overlay leaves the blue border unpainted');
        assert.deepEqual(pixelAt(overlayPaint, 12 - overlay.x, 12 - overlay.y), darkOverlay, 'Editable color overlay');
        const insetPaint = await decodePng(page, inset.dataUrl);
        assert.deepEqual(pixelAt(insetPaint, 9 - inset.x, 12 - inset.y), insetYellow, 'Editable inner stroke');
        const vectorPaint = await decodePng(page, vector.dataUrl);
        assert.deepEqual(pixelAt(vectorPaint, 9 - vector.x, 5 - vector.y), parentRed, 'Editable parent vector stroke');
        assert.deepEqual(pixelAt(vectorPaint, 12 - vector.x, 12 - vector.y), clearBorder, 'The vector stroke leaves the parent fill unpainted');
      }, exported => {
        checkRasterPixel(pixelAt(exported, 16, 11), [255, 0, 0, 128], 'The top border retains the partial parent mask alpha');
      });
      const host = clippedVectorBordersFixture(true);
      const hostName = host.parent.name;
      const hostGreen = [0, 255, 0, 255];
      const gradedChild = [128, 128, 144, 255];
      await checkAdvanced('clipped-vector-host-effects', host.buffer, [
        hostName, 'Child', 'Child / Color Overlay', 'Child / Stroke',
        hostName + ' / Gradient', hostName + ' / Vector Stroke', hostName + ' / Stroke',
      ], 3, [
        [10, 5, hostGreen, 'the host inset covers the child and parent vector border'],
        [13, 6, hostGreen, 'the green inset reaches the second row'],
        [13, 7, parentRed, 'the third red row stays above the gradient'],
        [15, 8, gradedChild, 'the gradient recolors the clipped child instead of the host fill'],
        [9, 6, clearBorder, 'the mask hole survives beneath all the styles'],
        [12, 10, clearBorder, 'the interior mask hole remains clear'],
        [12, 12, hostGreen, 'the inset extends two pixels from the clear mask'],
        [12, 13, gradedChild, 'the inset leaves paint three pixels from the clear mask alone'],
      ], async project => {
        const [base, , , , gradient, , inset] = project.layers;
        assert(!base.clipped && base.maskEnabled && base.maskDataUrl);
        assert(project.layers.slice(1).every(layer => layer.clipped && layer.visible && layer.blendMode === 'normal'));
        assert.equal(gradient.opacity, 0.5);
        assert.equal(inset.opacity, 1);
        const insetPaint = await decodePng(page, inset.dataUrl);
        // One across and two up from the hole, the disk reaches 3 - sqrt(5) pixels.
        checkRasterPixel(pixelAt(insetPaint, 13 - inset.x, 8 - inset.y),
          [0, 255, 0, Math.round((3 - Math.sqrt(5)) * 256)], 'Antialiased inset at a diagonal');
        assert.deepEqual(pixelAt(insetPaint, 12 - inset.x, 12 - inset.y), hostGreen, 'Editable masked inset');
        assert.deepEqual(pixelAt(insetPaint, 12 - inset.x, 13 - inset.y), clearBorder, 'Editable inset stops at two pixels');
      }, exported => {
        checkRasterPixel(pixelAt(exported, 16, 11), [0, 255, 0, 128], 'The green inset retains exact partial mask alpha');
      });
      await checkAdvanced('reduced-opacity-stroke-pair', reducedOpacityStrokePairFixture(), [
        'Translucent rectangle / Stroke', 'Translucent rectangle', 'Translucent rectangle / Stroke',
      ], 3, [
        [0, 4, [0, 0, 0, 0], 'outside all paint'],
        [5, 4, [255, 0, 0, 128], 'original fill in the interior'],
        [8, 4, [0, 0, 255, 128], 'outside stroke at a fully covered edge'],
      ], async project => {
        const [outside, base, inside] = project.layers;
        assert(!outside.clipped && !base.clipped && inside.clipped);
        assert.deepEqual([outside.opacity, base.opacity, inside.opacity], [128 / 255, 128 / 255, 1]);
        const paint = await decodePng(page, base.dataUrl);
        assert.deepEqual(pixelAt(paint, 0, 2), [255, 0, 0, 128], 'original edge remains editable');
      }, exported => {
        // The inside color replaces the half-covered red edge. The outside
        // stroke fills the other half. Layer opacity halves both contributions.
        const [red, green, blue, alpha] = pixelAt(exported, 3, 4);
        assert.equal(alpha, 128, 'paired strokes apply layer opacity once');
        const premultiplied = [red, green, blue].map(value => Math.round(value * alpha / 255));
        assert(premultiplied.every((value, i) => Math.abs(value - [0, 64, 64][i]) <= 1),
          `paired stroke edge premultiplied RGB: ${premultiplied}`);
      });
      for (const shape of ['rectangle', 'ellipse']) {
        const { buffer, name, left, top: paintTop, paint, samples } = fadingRasterStrokeFixture(shape);
        const plain = writePsdBuffer({ width: 25, height: 21, children: [
          { name: 'Plain raster', left, top: paintTop, imageData: paint },
        ] });
        await pick('Open', { name: 'plain.psd', mimeType: psdMimeType, buffer: plain });
        await page.getByText('Plain raster', { exact: true }).waitFor();
        const control = await decodePng(page, (await save()).layers[0].dataUrl);
        for (let i = 0; i < paint.data.length; i += 4) {
          checkRasterPixel(control.pixels.slice(i, i + 4), [...paint.data.subarray(i, i + 4)], 'Plain raster');
        }
        const checkLayers = async (stroke, source, strokeSamples) => {
          assert(stroke.visible && !stroke.isAdjustment && !stroke.clipped && !stroke.maskDataUrl);
          assert.equal(stroke.blendMode, 'normal');
          assert.equal(stroke.opacity, 1);
          assert.deepEqual([source.x, source.y, source.width, source.height], [left, paintTop, paint.width, paint.height]);
          const paintPixels = await decodePng(page, source.dataUrl);
          assert.deepEqual(paintPixels, control, 'The stroke leaves the original raster unchanged');
          const strokePixels = await decodePng(page, stroke.dataUrl);
          for (const [x, y, rgba, label] of strokeSamples) {
            if (rgba[3] === 0) continue;
            checkRasterPixel(pixelAt(strokePixels, x - stroke.x, y - stroke.y), rgba, 'Editable ' + label);
          }
        };
        const dryMargin = [22, 18, [0, 0, 0, 0], 'unrelated transparent margin'];
        await checkAdvanced(`fading-raster-${shape}`, buffer, [`${name} / Stroke`, name], 1, [
          [12, 10, [138, 0, 117, 255], 'original paint over the stroke', 1],
          [3, 3, [0, 0, 0, 0], 'diagonal gap outside the stroke'],
          dryMargin,
        ], project => checkLayers(project.layers[0], project.layers[1], samples), exported => {
          assert.equal(pixelAt(exported, 12, 10)[3], 255, 'Center remains opaque');
          for (const [x, y, rgba, label] of samples) checkRasterPixel(pixelAt(exported, x, y), rgba, label);
        });
        if (shape === 'rectangle') {
          const centered = fadingRasterStrokeFixture(shape, 'center');
          await checkAdvanced('fading-raster-centered', centered.buffer, [centered.name, `${centered.name} / Stroke`], 1, [
            dryMargin,
          ], project => checkLayers(project.layers[1], project.layers[0], centered.samples), exported => {
            for (const [x, y, rgba, label] of centered.samples) checkRasterPixel(pixelAt(exported, x, y), rgba, label);
          });
        }
      }
      await checkAdvanced('gradient-shape-outset', gradientShapeOutsetFixture(), [
        'Fading vector fill / Stroke', 'Fading vector fill',
      ], 1, [
        [3, 4, [0, 255, 0, 255], 'stroke outside opaque side'],
        [5, 4, [255, 0, 0, 128], 'partially transparent fill retains coverage'],
        [7, 4, [0, 0, 0, 0], 'transparent fill inside the same contour'],
        [8, 4, [0, 255, 0, 255], 'stroke outside transparent side'],
        [9, 4, [0, 0, 0, 0], 'outside the stroke'],
      ], async project => {
        const [outside, base] = project.layers;
        assert(!outside.clipped && !base.clipped);
        const paint = await decodePng(page, base.dataUrl);
        assert.deepEqual(pixelAt(paint, 2, 2), [255, 0, 0, 128]);
      });
      const compound = compoundStrokeFixture();
      const greenStroke = [0, 255, 0, 255];
      const blueStroke = [0, 0, 255, 255];
      const clear = [0, 0, 0, 0];
      await checkAdvanced('compound-vector-strokes', compound.buffer, [
        'Fading compound outside / Stroke', 'Fading compound outside',
        'Fading compound inside', 'Fading compound inside / Stroke',
      ], 1, [
        [0, 1, greenStroke, 'outside stroke reaches the document edge'],
        [14, 7, greenStroke, 'outside stroke is opaque beyond translucent paint'],
        [15, 7, clear, 'only one pixel of outside stroke'],
        [2, 7, greenStroke, 'outside stroke follows the first hole'],
        [8, 7, greenStroke, 'outside stroke follows the second hole'],
        [3, 7, clear, 'first hole stays open'],
        [9, 7, clear, 'second hole stays open'],
        [18, 8, blueStroke, 'inside stroke is opaque over translucent paint'],
        [31, 8, blueStroke, 'inside stroke reaches the opposite document edge'],
        [19, 7, blueStroke, 'inside stroke borders the first hole'],
        [25, 7, blueStroke, 'inside stroke borders the second hole'],
        [20, 7, clear, 'inside stroke stays out of the first hole'],
        [26, 7, clear, 'inside stroke stays out of the second hole'],
      ], async project => {
        const [outside, outerPaint, innerPaint, inset] = project.layers;
        for (const layer of project.layers) {
          assert(layer.visible && !layer.clipped && !layer.isAdjustment && !layer.maskDataUrl);
          assert.equal(layer.blendMode, 'normal');
          assert.equal(layer.opacity, 1);
        }
        for (const [i, layer] of [outerPaint, innerPaint].entries()) {
          const expected = compound.children[i];
          assert.deepEqual([layer.x, layer.y, layer.width, layer.height],
            [expected.left, expected.top, expected.imageData.width, expected.imageData.height]);
          const actual = await decodePng(page, layer.dataUrl);
          for (let at = 0; at < expected.imageData.data.length; at += 4) {
            checkRasterPixel(actual.pixels.slice(at, at + 4), [...expected.imageData.data.subarray(at, at + 4)], 'Original compound paint');
          }
        }
        const outerStroke = await decodePng(page, outside.dataUrl);
        checkRasterPixel(pixelAt(outerStroke, 14 - outside.x, 1 - outside.y), [0, 255, 0, 150], 'Diagonal corner coverage');
        assert.deepEqual(pixelAt(outerStroke, -1 - outside.x, 3 - outside.y), greenStroke, 'Editable stroke beyond x=0');
        assert.deepEqual(pixelAt(outerStroke, 2 - outside.x, 7 - outside.y), greenStroke, 'Editable outset along the hole');
        assert.deepEqual(pixelAt(outerStroke, 6 - outside.x, 7 - outside.y), clear, 'Outset leaves the interior alone');
        const innerStroke = await decodePng(page, inset.dataUrl);
        assert.deepEqual(pixelAt(innerStroke, 19 - inset.x, 7 - inset.y), blueStroke, 'Editable inset along the hole');
        assert.deepEqual(pixelAt(innerStroke, 20 - inset.x, 7 - inset.y), clear, 'Inset preserves the hole');
      }, exported => {
        checkRasterPixel(pixelAt(exported, 0, 7), [255, 0, 0, 104], 'Original paint at the document edge');
        checkRasterPixel(pixelAt(exported, 6, 7), [255, 0, 0, 128], 'Original paint between the outlined holes');
        checkRasterPixel(pixelAt(exported, 24, 11), [255, 0, 0, 128], 'Original paint away from the inset');
      });
      // The expanded contour runs from x=3 to x=9. With two stops, classic
      // cubic interpolation between repeated endpoints is t/2 + 3t²/2 − t³.
      const gradientSamples = [
        [3, 4, [24, 176, 232, 255], 'first stop on the left side'],
        [5, 2, [88, 138, 168, 255], 'one third across the top side'],
        [6, 2, [132, 112, 124, 255], 'integer midpoint on the top side'],
        [6, 7, [132, 112, 124, 255], 'horizontal midpoint on the bottom side'],
        [8, 4, [214, 63, 42, 255], 'gradient reaches the transparent edge'],
      ];
      await checkAdvanced('gradient-outside-stroke', gradientStrokeFixture(), [
        'Gradient stroke source / Stroke', 'Gradient stroke source',
      ], 1, [
        ...gradientSamples,
        [5, 4, [255, 0, 0, 128], 'partly transparent paint stays unchanged'],
        [7, 4, [0, 0, 0, 0], 'the stroke does not cover transparent paint inside the contour'],
        [9, 4, [0, 0, 0, 0], 'outside the stroke'],
      ], async project => {
        const [stroke, paint] = project.layers;
        assert(stroke.visible && !stroke.isAdjustment && !stroke.clipped && !stroke.maskDataUrl);
        assert.equal(stroke.blendMode, 'normal');
        assert.equal(stroke.opacity, 1);
        const pixels = await decodePng(page, stroke.dataUrl);
        for (const [x, y, rgba] of gradientSamples) {
          assert.deepEqual(pixelAt(pixels, x - stroke.x, y - stroke.y), rgba, 'Editable gradient stroke');
        }
        assert.deepEqual(pixelAt(await decodePng(page, paint.dataUrl), 2, 2), [255, 0, 0, 128]);
      });
      await checkAdvanced('linked-pattern-outside-stroke', patternStrokeFixture(), [
        'Linked tile source / Stroke', 'Linked tile source',
      ], 1, [
        ...strokeSides.map(([x, y]) => [x, y, patternColorAt(x, y), 'opaque pattern witness']),
        [4, 4, [255, 0, 0, 255], 'paint remains above the linked stroke'],
        [7, 4, [0, 0, 0, 0], 'transparent paint inside the contour'],
        [9, 4, [0, 0, 0, 0], 'transparency beyond the pattern stroke'],
      ], async project => {
        const [stroke, paint] = project.layers;
        assert(stroke.visible && !stroke.isAdjustment && !stroke.clipped && !stroke.maskDataUrl);
        assert.equal(stroke.blendMode, 'normal');
        assert.equal(stroke.opacity, 1);
        const pixels = await decodePng(page, stroke.dataUrl);
        for (const [x, y] of strokeSides) {
          assert.deepEqual(pixelAt(pixels, x - stroke.x, y - stroke.y), patternColorAt(x, y), 'Editable pattern stroke');
        }
        assert.deepEqual(pixelAt(await decodePng(page, paint.dataUrl), 2, 2), [255, 0, 0, 128]);
      });
      await checkAdvanced('stale-pattern-witness', patternStrokeFixture(true), [
        'Stale tile source',
      ], 1, [
        ...strokeSides.map(([x, y]) => [x, y, [0, 0, 0, 0], 'stale saved witness prevents the stroke']),
        [4, 4, [255, 0, 0, 255], 'paint remains when the stroke is rejected'],
      ], async project => {
        assert.deepEqual(pixelAt(await decodePng(page, project.layers[0].dataUrl), 2, 2), [255, 0, 0, 128]);
      });
      await checkAdvanced('obscured-pattern', patternStrokeFixture(false, true), [
        'Linked tile source', 'Cover',
      ], 1, [
        ...strokeSides.map(([x, y]) => [x, y, patternColorAt(x, y), 'cover supplies matching colors']),
      ], async project => {
        assert.deepEqual(pixelAt(await decodePng(page, project.layers[0].dataUrl), 2, 2), [255, 0, 0, 128]);
      });
      await checkAdvanced('raster-text', rasterTextFixture(), ['Text backing', 'Verified glyph', 'Stale reference'], 1, [
        [2, 0, [236, 165, 190, 255], 'verified partial text coverage', 2],
        [2, 1, [229, 136, 169, 255], 'stale reference preserves source coverage', 2],
        [4, 1, [200, 0, 70, 255], 'opaque paint is unchanged'],
      ], async project => {
        const glyph = await decodePng(page, project.layers[1].dataUrl);
        const stale = await decodePng(page, project.layers[2].dataUrl);
        assert.deepEqual([0, 1, 2, 3, 4].map(x => pixelAt(glyph, x, 0)[3]), [0, 24, 90, 155, 255]);
        assert.deepEqual([0, 1, 2, 3, 4].map(x => pixelAt(stale, x, 0)[3]), [0, 34, 119, 187, 255]);
      });
      console.log(`${name}: PSD clipping, vectors, adjustments, effects, text and editable reload passed`);
    }
    await pick('Open', { name: 'nested.psd', mimeType: psdMimeType, buffer: layered });
    await page.getByRole('alert').filter({ hasText: /nested\.psd.*Compare with the original/ }).waitFor();
    const originalLayer = page.getByText('Outer/Inner/Masked tint', { exact: true });
    await originalLayer.waitFor();
    const original = await save();
    const firstExport = await exportPng('nested import');

    await top('New').click();
    await button('Create', newDialog()).click();
    await originalLayer.waitFor({ state: 'hidden' });
    await pick('Load', {
      name: 'nested-project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)),
    });
    await originalLayer.waitFor();
    const reloaded = await save();
    const secondExport = await exportPng('nested reload');

    // Keep an unsaved edit and its history through a rejected replacement.
    await originalLayer.dblclick();
    const nameInput = page.getByRole('textbox', { name: 'Rename layer' });
    await nameInput.fill('Unsaved tint name');
    await nameInput.press('Enter');
    const editedLayer = page.getByText('Unsaved tint name', { exact: true });
    await editedLayer.waitFor();
    const previousPrompts = confirmations.length;
    await pick('Open', { name: 'too-deep.psd', mimeType: psdMimeType, buffer: excessiveDepth });
    await page.getByRole('alert').filter({ hasText: /Could not load too-deep\.psd: PSD group nesting is too deep/ }).waitFor();
    assert.deepEqual(confirmations.slice(previousPrompts), ['confirm']);
    assert(await editedLayer.isVisible(), 'The edited project must survive a rejected replacement');
    assert.equal(await page.locator('aside [draggable=true]').count(), original.layers.length);
    const preservedExport = await exportPng('nested rejected replacement');
    await top('Undo').click();
    await originalLayer.waitFor();
    const undoneExport = await exportPng('nested undo');
    assert.deepEqual(errors, []);

    // Keep decoded verification buffers out of the editor's undo and export peaks.
    const verifier = await context.newPage();
    await page.close();
    await verifier.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await verifier.goto(serverUrl);
    await assertProject(verifier, original);
    await assertProject(verifier, reloaded);
    const before = await decodePng(verifier, firstExport);
    assertComposite(before);
    assert.deepEqual(await decodePng(verifier, secondExport), before, 'Save and reload must preserve every composite pixel');
    assert.deepEqual(await decodePng(verifier, preservedExport), before, 'Rejected PSD must preserve every composite pixel');
    assert.deepEqual(await decodePng(verifier, undoneExport), before, 'Undo must restore every composite pixel');
    console.log(`${name}: nested PSD layers, masks, compositing, project reload and rejected replacement passed`);
  } finally {
    await context.close();
  }
}

const names = process.argv.slice(2).filter(arg => arg !== '--large' && arg !== '--single-session');
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
const layered = fixture();
console.log(`PSD fixture ${dimensions.width}x${dimensions.height}, ${layered.length} bytes`);
const excessiveDepth = tooDeepFixture();
const server = await preview({
  preview: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
try {
  for (const name of names) await verify(name, server.resolvedUrls.local[0], layered, excessiveDepth);
} finally {
  await server.close();
}
