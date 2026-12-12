export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'darker-color'
  | 'lighten'
  | 'lighter-color'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion';

export type AdjustmentVersion = 1 | 2;

export interface Layer {
  id: string;
  name: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  x: number;
  y: number;
  opacity: number;
  visible: boolean;
  blendMode: BlendMode;
  /** Shares the nearest non-clipped raster layer's coverage in a contiguous stack. */
  clipped?: boolean;
  /** External clips on a flattened pass-through group see its blended backdrop. */
  clippingPassThrough?: boolean;
  thumbnail: string;
  revision: number;
  mask: HTMLCanvasElement | null;
  maskCtx: CanvasRenderingContext2D | null;
  maskEnabled: boolean;
  isAdjustment: boolean;
  adjustmentVersion: AdjustmentVersion;
  adjustmentValues: AdjustmentValues | null;
}

export interface AdjustmentValues {
  brightness: number;
  contrast: number;
  saturation: number;
  hue: number;
  temperature: number;
  vibrance: number;
  exposure: number;
  highlights: number;
  shadows: number;
}

export type ToolType = 'move' | 'crop' | 'brush' | 'text' | 'eraser' | 'fill' | 'gradient' | 'eyedropper' | 'select' | 'rectangle' | 'ellipse' | 'line' | 'clone' | 'wand';

export type ShapeMode = 'fill' | 'stroke';

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EditorState {
  layers: Layer[];
  activeLayerId: string | null;
  width: number;
  height: number;
  tool: ToolType;
  zoom: number;
  panX: number;
  panY: number;
}

export const BLEND_MODES: BlendMode[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'darker-color',
  'lighten',
  'lighter-color',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
];

export const BLEND_MODE_LABELS: Record<BlendMode, string> = {
  'normal': 'Normal',
  'multiply': 'Multiply',
  'screen': 'Screen',
  'overlay': 'Overlay',
  'darken': 'Darken',
  'darker-color': 'Darker Color',
  'lighten': 'Lighten',
  'lighter-color': 'Lighter Color',
  'color-dodge': 'Color Dodge',
  'color-burn': 'Color Burn',
  'hard-light': 'Hard Light',
  'soft-light': 'Soft Light',
  'difference': 'Difference',
  'exclusion': 'Exclusion',
};
