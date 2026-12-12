<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { onMount } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import type { Layer, Point, Rect } from '../types';
  import { rectFromPoints, clamp } from '../utils/math';
  import { LIMITS } from '../utils/limits';
  import { paintBrushSegment, type BrushPoint } from '../canvas/brush';
  import { updateThumbnail } from '../canvas/layer';

  let canvasEl: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D;
  let containerEl: HTMLDivElement;
  let cropActions = $state<HTMLDivElement>();

  let isPanning = false;
  let isDragging = false;
  let isCropDragging = false;
  let isSelectDragging = false;
  let isShapeDragging = false;
  let dragStart: Point = { x: 0, y: 0 };
  let panStart = { x: 0, y: 0 };
  let cropRect: Rect | null = $state(null);
  let cursorPos = $state<Point>({ x: 0, y: 0 });
  let lastBrushPos: Point | null = null;
  let brushStroke: { context: CanvasRenderingContext2D; mode: 'brush' | 'eraser' | 'hide' | 'reveal'; last: BrushPoint | null } | null = null;
  let textPos: Point | null = $state(null);
  let textValue = $state('');
  let textInputEl: HTMLTextAreaElement | null = $state(null);
  let sampledColor = $state<string | null>(null);
  let shapeStart: Point | null = null;
  let shapeCurrent: Point | null = null;
  let shapeSnapshot: ImageData | null = null;
  let shapeLayer: typeof editor.activeLayer = null;
  let gradientDrag: { layer: Layer; start: Point; end: Point } | null = null;

  $effect(() => {
    if (textInputEl) {
      textInputEl.focus();
    }
  });

  let pointers = new Map<number, Point>();
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let pinchStartCenter = { x: 0, y: 0 };
  let isPinching = false;
  let gestureBlocked = false;
  let pendingTouch: PointerEvent | null = null;
  let touchHistory: symbol | null = null;
  let touchSelection: Rect | null = null;
  let pointerPressure = 1;
  let cloneOffset: Point | null = null;

  let resizeRaf = 0;
  let renderRaf = 0;
  const keyboardPan: Readonly<Record<string, Point | undefined>> = {
    ArrowLeft: { x: 40, y: 0 }, ArrowRight: { x: -40, y: 0 },
    ArrowUp: { x: 0, y: 40 }, ArrowDown: { x: 0, y: -40 },
  };

  function setupCanvas() {
    const rect = containerEl.getBoundingClientRect();
    canvasEl.width = rect.width;
    canvasEl.height = rect.height;
    ctx = canvasEl.getContext('2d')!;
    editor.setViewportSize(rect.width, rect.height);
    render();
  }

  function render() {
    if (!ctx) return;
    editor.render(ctx, canvasEl.width, canvasEl.height);

    if (cropRect && editor.tool === 'crop') {
      drawCropOverlay();
    }

    if (editor.selectionRect && (editor.tool === 'select' || editor.tool === 'gradient')) {
      drawSelectionOverlay();
    }

    if (editor.showGrid && editor.hasImage) {
      drawGridOverlay();
    }

    if (gradientDrag && editor.tool === 'gradient' && gradientDrag.layer === editor.activeLayer) {
      drawGradientGuide(gradientDrag.start, gradientDrag.end);
    }
  }

  function requestRender() {
    if (renderRaf) return;
    renderRaf = requestAnimationFrame(() => {
      render();
      renderRaf = 0;
    });
  }

  function drawCropOverlay() {
    if (!cropRect) return;
    const vp = editor.viewport;
    const sx = cropRect.x * vp.zoom + vp.panX;
    const sy = cropRect.y * vp.zoom + vp.panY;
    const sw = cropRect.width * vp.zoom;
    const sh = cropRect.height * vp.zoom;

    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.clearRect(sx, sy, sw, sh);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(0, 0, canvasEl.width, sy);
    ctx.fillRect(0, sy + sh, canvasEl.width, canvasEl.height - sy - sh);
    ctx.fillRect(0, sy, sx, sh);
    ctx.fillRect(sx + sw, sy, canvasEl.width - sx - sw, sh);

    ctx.strokeStyle = '#89b4fa';
    ctx.lineWidth = 1;
    ctx.strokeRect(sx, sy, sw, sh);

    ctx.fillStyle = '#89b4fa';
    const handleSize = 6;
    const corners = [
      [sx, sy], [sx + sw, sy], [sx, sy + sh], [sx + sw, sy + sh],
    ];
    for (const [hx, hy] of corners) {
      ctx.fillRect(hx - handleSize / 2, hy - handleSize / 2, handleSize, handleSize);
    }
    ctx.restore();
  }

  function drawSelectionOverlay() {
    const r = editor.selectionRect;
    if (!r) return;
    const vp = editor.viewport;
    const sx = r.x * vp.zoom + vp.panX;
    const sy = r.y * vp.zoom + vp.panY;
    const sw = r.width * vp.zoom;
    const sh = r.height * vp.zoom;

    ctx.save();
    ctx.strokeStyle = '#89b4fa';
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(sx, sy, sw, sh);
    ctx.setLineDash([]);
    ctx.restore();
  }

  function drawGridOverlay() {
    const vp = editor.viewport;
    const gs = editor.gridSize;
    const cw = editor.width;
    const ch = editor.height;

    ctx.save();
    ctx.strokeStyle = 'rgba(137, 180, 250, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= cw; x += gs) {
      const sx = x * vp.zoom + vp.panX;
      ctx.moveTo(sx, vp.panY);
      ctx.lineTo(sx, ch * vp.zoom + vp.panY);
    }
    for (let y = 0; y <= ch; y += gs) {
      const sy = y * vp.zoom + vp.panY;
      ctx.moveTo(vp.panX, sy);
      ctx.lineTo(cw * vp.zoom + vp.panX, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawGradientGuide(start: Point, end: Point) {
    if (start.x === end.x && start.y === end.y) return;
    const vp = editor.viewport;
    const from = vp.canvasToScreen(start.x, start.y);
    const to = vp.canvasToScreen(end.x, end.y);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#181825';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.strokeStyle = '#181825';
    for (const [point, color] of [[from, editor.gradientStartColor], [to, editor.gradientEndColor]] as const) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  function clearGradientDrag() {
    if (!gradientDrag) return;
    gradientDrag = null;
    requestRender();
  }

  function onResize() {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      setupCanvas();
    });
  }

  function getPointerPos(e: PointerEvent): Point {
    const rect = canvasEl.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function getCanvasPos(screenPos: Point, snap = true): Point {
    const canvasPos = editor.viewport.screenToCanvas(screenPos.x, screenPos.y);
    return snap ? editor.snapPointToGrid(canvasPos) : canvasPos;
  }

  function resetGesture(rollback: boolean) {
    editor.endStroke();
    if (touchHistory) {
      editor.endGestureHistory(touchHistory, !rollback);
      touchHistory = null;
    }
    if (rollback && isSelectDragging) editor.setSelectionRect(touchSelection);
    if (rollback && shapeSnapshot && shapeLayer && editor.layers.includes(shapeLayer)) {
      shapeLayer.ctx.putImageData(shapeSnapshot, 0, 0);
      shapeLayer.revision++;
      editor.triggerRender();
    }
    if (rollback && isCropDragging) cropRect = null;
    touchSelection = null;
    pendingTouch = null;
    isPanning = false;
    isDragging = false;
    isCropDragging = false;
    isSelectDragging = false;
    isShapeDragging = false;
    editor.setShapePreviewActive(false);
    lastBrushPos = null;
    brushStroke = null;
    shapeStart = null;
    shapeCurrent = null;
    shapeSnapshot = null;
    shapeLayer = null;
    cloneOffset = null;
    clearGradientDrag();
  }

  function onPointerDown(e: PointerEvent) {
    if (editor.hasImage) canvasEl.focus({ preventScroll: true });
    canvasEl.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, getPointerPos(e));
    pointerPressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 1;
    if (pointers.size >= 2) {
      resetGesture(true);
      gestureBlocked = true;
      if (pointers.size === 2) {
        isPinching = true;
        const pts = [...pointers.values()];
        pinchStartDist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        pinchStartZoom = editor.zoom;
        pinchStartCenter = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      }
      return;
    }
    if (gestureBlocked) return;
    if (e.pointerType === 'touch') {
      pendingTouch = e;
      return;
    }
    startPointerAction(e);
  }

  function beginCanvasStroke(e: PointerEvent): boolean {
    if (e.pointerType !== 'touch') {
      editor.beginStroke();
      return true;
    }
    touchHistory = editor.beginGestureHistory();
    return touchHistory !== null;
  }

  function startPointerAction(e: PointerEvent) {
    shiftKeyState = e.shiftKey;
    const pos = getPointerPos(e);
    const rawCanvasPos = getCanvasPos(pos, false);
    const canvasPos = getCanvasPos(pos);

    if (editor.tool === 'clone' && e.altKey && editor.activeLayer) {
      editor.cloneSource = { ...canvasPos };
      return;
    }

    if (e.button === 1 || e.altKey || (e.button === 0 && editor.tool === 'move' && !editor.activeLayer) || e.pointerType === 'touch' && editor.tool === 'move') {
      isPanning = true;
      panStart = { x: pos.x - editor.viewport.panX, y: pos.y - editor.viewport.panY };
      return;
    }

    if (editor.tool === 'crop') {
      isCropDragging = true;
      dragStart = canvasPos;
      cropRect = { x: canvasPos.x, y: canvasPos.y, width: 0, height: 0 };
      return;
    }

    if (editor.tool === 'select') {
      isSelectDragging = true;
      dragStart = canvasPos;
      editor.setSelectionRect({ x: canvasPos.x, y: canvasPos.y, width: 0, height: 0 });
      return;
    }

    if (editor.tool === 'gradient') {
      const layer = editor.activeLayer;
      if (e.button === 0 && layer && !layer.isAdjustment) {
        gradientDrag = { layer, start: canvasPos, end: canvasPos };
      }
      return;
    }

    if (editor.tool === 'fill' && editor.activeLayer) {
      editor.floodFillAt(canvasPos.x, canvasPos.y);
      return;
    }

    if (editor.tool === 'wand' && editor.activeLayer) {
      editor.magicWandAt(canvasPos.x, canvasPos.y);
      return;
    }

    if (editor.tool === 'eyedropper' && editor.hasImage) {
      const color = editor.sampleColorAt(canvasPos.x, canvasPos.y);
      if (color) {
        editor.setBrushColor(color);
        editor.setTextColor(color);
        sampledColor = color;
      }
      return;
    }

    if (editor.tool === 'move' && editor.activeLayer) {
      editor.beginStroke();
      isDragging = true;
      dragStart = { x: rawCanvasPos.x - editor.activeLayer.x, y: rawCanvasPos.y - editor.activeLayer.y };
      return;
    }

    if (editor.tool === 'text' && editor.activeLayer) {
      const localX = canvasPos.x - editor.activeLayer.x;
      const localY = canvasPos.y - editor.activeLayer.y;
      textPos = { x: canvasPos.x, y: canvasPos.y };
      textValue = '';
      return;
    }

    if (editor.tool === 'brush' && editor.activeLayer && editor.brushOpacity > 0 && !editor.activeLayer.isAdjustment) {
      if (!beginCanvasStroke(e)) return;
      drawBrush(canvasPos);
      isDragging = true;
      lastBrushPos = canvasPos;
    }

    if (editor.tool === 'eraser' && editor.activeLayer && editor.brushOpacity > 0 && !editor.activeLayer.isAdjustment) {
      if (!beginCanvasStroke(e)) return;
      drawEraser(canvasPos);
      isDragging = true;
      lastBrushPos = canvasPos;
    }

    if (editor.tool === 'clone' && editor.activeLayer) {
      if (e.altKey) {
        editor.cloneSource = { x: canvasPos.x, y: canvasPos.y };
        return;
      }
      if (editor.cloneSource) {
        if (!beginCanvasStroke(e)) return;
        cloneOffset = { x: editor.cloneSource.x - canvasPos.x, y: editor.cloneSource.y - canvasPos.y };
        drawClone(canvasPos);
        isDragging = true;
        lastBrushPos = canvasPos;
      }
    }

    if ((editor.tool === 'rectangle' || editor.tool === 'ellipse' || editor.tool === 'line') && editor.activeLayer) {
      const layer = editor.activeLayer;
      shapeLayer = layer;
      shapeSnapshot = layer.ctx.getImageData(0, 0, layer.width, layer.height);
      editor.setShapePreviewActive(true);
      shapeStart = canvasPos;
      shapeCurrent = canvasPos;
      isShapeDragging = true;
    }
  }

  function onPointerMove(e: PointerEvent) {
    pointerPressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 1;
    if (pointers.has(e.pointerId)) {
      pointers.set(e.pointerId, getPointerPos(e));
    }

    if (isPinching && pointers.size === 2) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const center = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      const scale = dist / pinchStartDist;
      const newZoom = pinchStartZoom * scale;
      editor.viewport.setZoom(newZoom, pinchStartCenter.x, pinchStartCenter.y);
      editor.viewport.panX += center.x - pinchStartCenter.x;
      editor.viewport.panY += center.y - pinchStartCenter.y;
      pinchStartCenter = center;
      editor.zoom = editor.viewport.zoom;
      editor.triggerRender();
      return;
    }

    if (gestureBlocked) return;
    if (touchHistory && !editor.isGestureHistoryActive(touchHistory)) {
      resetGesture(false);
      gestureBlocked = true;
      return;
    }
    if (pendingTouch && pendingTouch.pointerId === e.pointerId) {
      const start = getPointerPos(pendingTouch);
      const current = getPointerPos(e);
      if (Math.hypot(current.x - start.x, current.y - start.y) < 5) return;
      touchSelection = editor.selectionRect ? { ...editor.selectionRect } : null;
      const initial = pendingTouch;
      pendingTouch = null;
      startPointerAction(initial);
    }

    shiftKeyState = e.shiftKey;
    const pos = getPointerPos(e);
    const rawCanvasPos = getCanvasPos(pos, false);
    const canvasPos = getCanvasPos(pos);
    cursorPos = canvasPos;

    if (gradientDrag) {
      gradientDrag.end = canvasPos;
      requestRender();
      return;
    }

    if (isPanning) {
      editor.setPan(pos.x - panStart.x, pos.y - panStart.y);
      requestRender();
      return;
    }

    if (isCropDragging) {
      cropRect = rectFromPoints(dragStart, canvasPos);
      cropRect.x = clamp(cropRect.x, 0, editor.width);
      cropRect.y = clamp(cropRect.y, 0, editor.height);
      cropRect.width = clamp(cropRect.width, 0, editor.width - cropRect.x);
      cropRect.height = clamp(cropRect.height, 0, editor.height - cropRect.y);
      requestRender();
      return;
    }

    if (isSelectDragging) {
      let r = rectFromPoints(dragStart, canvasPos);
      r.x = clamp(r.x, 0, editor.width);
      r.y = clamp(r.y, 0, editor.height);
      r.width = clamp(r.width, 0, editor.width - r.x);
      r.height = clamp(r.height, 0, editor.height - r.y);
      editor.setSelectionRect(r);
      requestRender();
      return;
    }

    if (isDragging && editor.tool === 'move' && editor.activeLayer) {
      const nextLayerPos = editor.snapPointToGrid({
        x: rawCanvasPos.x - dragStart.x,
        y: rawCanvasPos.y - dragStart.y,
      });
      const x = Math.round(nextLayerPos.x);
      const y = Math.round(nextLayerPos.y);
      if (editor.activeLayer.x !== x || editor.activeLayer.y !== y) {
        editor.activeLayer.x = x;
        editor.activeLayer.y = y;
        editor.markDocumentChanged();
        editor.triggerRender();
      }
      return;
    }

    if (isDragging && editor.tool === 'brush' && editor.activeLayer) {
      drawBrush(canvasPos, lastBrushPos);
      lastBrushPos = canvasPos;
    }

    if (isDragging && editor.tool === 'eraser' && editor.activeLayer) {
      drawEraser(canvasPos, lastBrushPos);
      lastBrushPos = canvasPos;
    }

    if (isDragging && editor.tool === 'clone' && editor.activeLayer && editor.cloneSource) {
      drawClone(canvasPos, lastBrushPos);
      lastBrushPos = canvasPos;
    }

    if (isShapeDragging && shapeStart) {
      if (editor.activeLayer !== shapeLayer) {
        resetGesture(true);
        return;
      }
      shapeCurrent = canvasPos;
      drawShapePreview();
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!pointers.has(e.pointerId)) return;
    if (pendingTouch?.pointerId === e.pointerId && !gestureBlocked) {
      const initial = pendingTouch;
      pendingTouch = null;
      startPointerAction(initial);
    }
    pointers.delete(e.pointerId);
    if (pointers.size < 2) isPinching = false;
    if (pointers.size === 0) {
      if (!gestureBlocked && gradientDrag && editor.tool === 'gradient') {
        editor.commitGradient({ ...gradientDrag, end: getCanvasPos(getPointerPos(e)) });
      }
      const shapeLayerChanged = isShapeDragging && editor.activeLayer !== shapeLayer;
      if (!gestureBlocked && !shapeLayerChanged && shapeStart && shapeCurrent) commitShape();
      resetGesture(shapeLayerChanged);
      gestureBlocked = false;
    }
  }

  function onPointerCancel(e: PointerEvent) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    resetGesture(true);
    isPinching = false;
    gestureBlocked = pointers.size > 0;
  }

  function applyCrop(e?: MouseEvent) {
    if (cropRect && cropRect.width > 1 && cropRect.height > 1) {
      editor.applyCrop(Math.round(cropRect.x), Math.round(cropRect.y), Math.round(cropRect.width), Math.round(cropRect.height));
    }
    cropRect = null;
    editor.setTool('move');
    render();
    if (e?.detail === 0) canvasEl.focus({ preventScroll: true });
  }

  function cancelCrop(e?: MouseEvent) {
    cropRect = null;
    render();
    if (e?.detail === 0) canvasEl.focus({ preventScroll: true });
  }

  function drawBrush(pos: Point, prev: Point | null = null) {
    paintBrush(pos, prev, 'brush');
  }

  function drawEraser(pos: Point, prev: Point | null = null) {
    paintBrush(pos, prev, 'eraser');
  }

  function paintBrush(pos: Point, prev: Point | null, tool: 'brush' | 'eraser') {
    const layer = editor.activeLayer;
    const paintingMask = editor.isPaintingMask;
    const context = paintingMask ? layer?.maskCtx : layer?.ctx;
    const mode = paintingMask ? editor.maskPaintEffect : tool;
    if (!layer || layer.isAdjustment || !context) {
      brushStroke = null;
      return;
    }

    if (!prev) brushStroke = { context, mode, last: null };
    if (brushStroke?.context !== context || brushStroke.mode !== mode) {
      // A layer switch or undo may replace the canvas during a stroke.
      brushStroke = null;
      return;
    }

    const pressure = editor.usePenPressure ? clamp(pointerPressure, 0.1, 1) : 1;
    const point = { x: pos.x - layer.x, y: pos.y - layer.y, radius: editor.brushSize * pressure };
    const painted = paintBrushSegment(context, {
      color: mode === 'brush' ? editor.brushColor : '#ffffff',
      operation: mode === 'hide' || mode === 'eraser' ? 'destination-out' : 'source-over',
      hardness: editor.brushHardness,
      opacity: editor.brushOpacity,
    }, point, brushStroke.last);
    brushStroke.last = point;
    if (!painted) return;
    editor.markGestureChanged(touchHistory);
    if (!paintingMask) layer.revision++;
    editor.triggerRender();
  }

  function drawClone(pos: Point, prev: Point | null = null) {
    if (!editor.activeLayer || !editor.cloneSource) return;
    const layer = editor.activeLayer;
    const src = cloneOffset ? { x: pos.x + cloneOffset.x, y: pos.y + cloneOffset.y } : editor.cloneSource;
    const localX = pos.x - layer.x;
    const localY = pos.y - layer.y;
    const srcX = src.x - layer.x;
    const srcY = src.y - layer.y;
    const radius = editor.brushSize;

    const previous = prev ?? pos;
    const steps = Math.max(1, Math.ceil(Math.hypot(pos.x - previous.x, pos.y - previous.y) / 2));
    for (let i = prev ? 1 : 0; i <= steps; i++) {
      const t = i / steps;
      const cx = previous.x + (pos.x - previous.x) * t - layer.x;
      const cy = previous.y + (pos.y - previous.y) * t - layer.y;
      const sx = cx + (srcX - localX);
      const sy = cy + (srcY - localY);
      layer.ctx.save();
      layer.ctx.globalAlpha = editor.cloneOpacity / 100;
      layer.ctx.beginPath();
      layer.ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      layer.ctx.clip();
      layer.ctx.drawImage(layer.canvas, sx - radius, sy - radius, radius * 2, radius * 2, cx - radius, cy - radius, radius * 2, radius * 2);
      layer.ctx.restore();
    }

    editor.markGestureChanged(touchHistory);
    layer.revision++;
    editor.triggerRender();
  }

  function drawShapePreview() {
    const layer = shapeLayer;
    if (!layer || !shapeSnapshot || !shapeStart || !shapeCurrent) return;
    layer.ctx.putImageData(shapeSnapshot, 0, 0);
    drawShape(layer.ctx, shapeStart, shapeCurrent, shiftKeyState);
    layer.revision++;
    editor.triggerRender();
  }

  function drawShape(ctx2: CanvasRenderingContext2D, start: Point, end: Point, shiftKey: boolean) {
    const layer = editor.activeLayer!;
    const sx = start.x - layer.x;
    const sy = start.y - layer.y;
    let ex = end.x - layer.x;
    let ey = end.y - layer.y;

    if (shiftKey && editor.tool !== 'line') {
 const size = Math.max(Math.abs(ex - sx), Math.abs(ey - sy));
      ex = sx + Math.sign(ex - sx) * size;
      ey = sy + Math.sign(ey - sy) * size;
    }

    ctx2.save();
    ctx2.fillStyle = editor.brushColor;
    ctx2.strokeStyle = editor.brushColor;
    ctx2.lineWidth = editor.shapeStrokeWidth;
    ctx2.lineCap = 'round';
    ctx2.lineJoin = 'round';

    if (editor.tool === 'rectangle') {
      const x = Math.min(sx, ex);
      const y = Math.min(sy, ey);
      const w = Math.abs(ex - sx);
      const h = Math.abs(ey - sy);
      const r = Math.min(editor.shapeCornerRadius, w / 2, h / 2);
      ctx2.beginPath();
      if (r > 0) {
        ctx2.moveTo(x + r, y);
        ctx2.arcTo(x + w, y, x + w, y + h, r);
        ctx2.arcTo(x + w, y + h, x, y + h, r);
        ctx2.arcTo(x, y + h, x, y, r);
        ctx2.arcTo(x, y, x + w, y, r);
        ctx2.closePath();
      } else {
        ctx2.rect(x, y, w, h);
      }
      if (editor.shapeMode === 'fill') ctx2.fill();
      else ctx2.stroke();
    } else if (editor.tool === 'ellipse') {
      const cx = (sx + ex) / 2;
      const cy = (sy + ey) / 2;
      const rx = Math.abs(ex - sx) / 2;
      const ry = Math.abs(ey - sy) / 2;
      ctx2.beginPath();
      ctx2.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      if (editor.shapeMode === 'fill') ctx2.fill();
      else ctx2.stroke();
    } else if (editor.tool === 'line') {
      ctx2.beginPath();
      ctx2.moveTo(sx, sy);
      if (shiftKey) {
        const dx = ex - sx;
        const dy = ey - sy;
        const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.sqrt(dx * dx + dy * dy);
        ctx2.lineTo(sx + Math.cos(angle) * len, sy + Math.sin(angle) * len);
      } else {
        ctx2.lineTo(ex, ey);
      }
      ctx2.stroke();
    }

    ctx2.restore();
  }

  function commitShape() {
    if (!shapeLayer || !shapeSnapshot || !shapeStart || !shapeCurrent) return;
    shapeLayer.ctx.putImageData(shapeSnapshot, 0, 0);
    editor.commitShape(shapeStart, shapeCurrent, shiftKeyState);
  }

  let shiftKeyState = false;

  function cancelText() {
    textPos = null;
    textValue = '';
  }

  function commitText() {
    if (textPos && textValue.trim()) {
      editor.commitText(textValue, textPos.x, textPos.y);
    }
    textPos = null;
    textValue = '';
  }

  function onTextKeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      commitText();
      canvasEl.focus({ preventScroll: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelText();
      canvasEl.focus({ preventScroll: true });
    }
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const pos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    editor.setZoom(editor.zoom * delta, pos.x, pos.y);
    render();
  }

  function navigateCanvas(key: string): boolean {
    if (key === '+' || key === '=') editor.zoomIn();
    else if (key === '-') editor.zoomOut();
    else if (key === 'Home') editor.fitToScreen();
    else {
      if (!Object.hasOwn(keyboardPan, key)) return false;
      const pan = keyboardPan[key];
      if (!pan) return false;
      editor.setPan(editor.viewport.panX + pan.x, editor.viewport.panY + pan.y);
      editor.triggerRender();
    }
    return true;
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input, textarea, select'))) return;
    const canvasFocused = e.target === canvasEl || e.target === canvasEl?.closest('main');
    if (canvasFocused && editor.hasImage && !pointers.size && !e.ctrlKey && !e.metaKey && !e.altKey && navigateCanvas(e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && gradientDrag) {
      e.preventDefault();
      clearGradientDrag();
      return;
    }
    if (canvasFocused && e.key === 'Enter' && editor.tool === 'crop' && cropRect) {
      e.preventDefault();
      applyCrop();
    } else if (e.key === 'Escape' && cropRect) {
      e.preventDefault();
      const returnFocus = e.target instanceof Node && cropActions?.contains(e.target);
      cancelCrop();
      if (returnFocus) canvasEl.focus({ preventScroll: true });
    } else if (e.key === 'Escape' && textPos) {
      e.preventDefault();
      cancelText();
    }
  }

  $effect(() => {
    editor.needsRender;
    if (renderRaf) cancelAnimationFrame(renderRaf);
    renderRaf = requestAnimationFrame(() => {
      render();
      renderRaf = 0;
    });
  });

  onMount(() => {
    setupCanvas();
    // Collapsing the mobile inspector resizes the canvas without a window resize.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (canvasEl && (canvasEl.width !== containerEl.clientWidth || canvasEl.height !== containerEl.clientHeight)) onResize();
    });
    observer?.observe(containerEl);
    return () => {
      observer?.disconnect();
      resetGesture(true);
      cancelAnimationFrame(renderRaf);
      cancelAnimationFrame(resizeRaf);
    };
  });
</script>

<svelte:window onresize={onResize} onkeydown={onKeydown} />

<div bind:this={containerEl} class="absolute inset-0 overflow-hidden">
  <canvas
    bind:this={canvasEl}
    tabindex={editor.hasImage ? 0 : undefined}
    aria-label={i18n.t('canvas.label')}
    aria-describedby={editor.hasImage ? 'canvas-keyboard-hint' : undefined}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
    onlostpointercapture={onPointerCancel}
    onwheel={onWheel}
    style="touch-action: none;"
    class="focus-visible:outline-offset-[-3px] cursor-{editor.tool === 'crop' ? 'crosshair' : editor.tool === 'brush' ? 'crosshair' : editor.tool === 'eraser' ? 'crosshair' : editor.tool === 'fill' || editor.tool === 'gradient' ? 'crosshair' : editor.tool === 'eyedropper' ? 'crosshair' : editor.tool === 'select' ? 'crosshair' : editor.tool === 'rectangle' ? 'crosshair' : editor.tool === 'ellipse' ? 'crosshair' : editor.tool === 'line' ? 'crosshair' : editor.tool === 'text' ? 'text' : 'default'}"
  ></canvas>
  {#if editor.hasImage}
    <p id="canvas-keyboard-hint" class="sr-only">{i18n.t('canvas.keyboardHint')}</p>
  {/if}

  {#if !editor.hasImage}
    <div class="absolute inset-0 flex items-center justify-center pointer-events-none">
      <div class="text-center text-gray-600">
        <svg class="w-16 h-16 mx-auto mb-4 opacity-40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="9" cy="9" r="2" />
          <path d="M21 15l-5-5L5 21" />
        </svg>
        <p class="text-lg mb-1 text-gray-400">{i18n.t('canvas.empty.title')}</p>
        <p class="text-sm">{i18n.t('canvas.empty.description')}</p>
        <p class="text-xs mt-2 text-gray-400">{i18n.t('canvas.empty.formats')}</p>
      </div>
    </div>
  {/if}

  {#if editor.tool === 'crop' && cropRect && cropRect.width > 5}
    <div bind:this={cropActions} class="absolute bottom-4 left-1/2 -translate-x-1/2 flex gap-2 bg-surface-light rounded-lg px-3 py-2 shadow-lg">
      <button class="px-3 py-1 rounded bg-accent text-surface-dark text-sm font-medium" onclick={applyCrop}>
        {i18n.t('canvas.applyCrop')}
      </button>
      <button class="px-3 py-1 rounded hover:bg-surface-lighter text-gray-400 text-sm" onclick={cancelCrop}>
        {i18n.t('dialog.cancel')}
      </button>
    </div>
  {/if}

  {#if editor.tool === 'eyedropper' && sampledColor}
    <div class="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2 bg-surface-light rounded-lg px-3 py-2 shadow-lg">
      <div class="w-5 h-5 rounded border border-surface-lighter" style="background: {sampledColor}"></div>
      <span class="text-sm text-gray-300 font-mono">{sampledColor}</span>
    </div>
  {/if}
</div>

{#if textPos}
  <div
    class="absolute z-20"
    style="left: {textPos.x * editor.zoom + editor.viewport.panX}px; top: {textPos.y * editor.zoom + editor.viewport.panY}px;"
  >
    <textarea
      bind:this={textInputEl}
      bind:value={textValue}
      onkeydown={onTextKeydown}
      onblur={() => { if (textPos) commitText(); }}
      class="bg-transparent outline-none resize-none border border-dashed border-accent px-1 py-0 text-gray-200 whitespace-nowrap overflow-hidden"
      style="font: {editor.textItalic ? 'italic ' : ''}{editor.textBold ? 'bold ' : ''}{editor.textSize * editor.zoom}px {editor.textFont}; color: {editor.textColor}; line-height: 1.2; min-width: 200px;"
      rows="1"
      maxlength={LIMITS.maxTextLength}
      placeholder={i18n.t('canvas.text')} aria-label={i18n.t('canvas.text')}
    ></textarea>
    <div class="text-xs text-gray-500 mt-1">{i18n.t('canvas.textHint')}</div>
  </div>
{/if}
