# 900Image roadmap

[v0.9.0-rc.3](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.3) is a prerelease. Stable promotion remains blocked pending [further validation](docs/release/0.9.0-rc.3-validation-matrix.md), including physical iOS and Android testing.

## Changes in RC3

- Clip layers to a shared base and use Lighter Color or Darker Color. These features require [project version 3](docs/user-guide.md#sharing-with-an-older-editor), which RC2 cannot open.
- Import more Photoshop shapes, masks, adjustments, gradients, color overlays and strokes as editable pixel layers. [Compare the result](docs/release/project-compatibility.md) with the original before editing.
- Keep both versions when two tabs edit the same recovery copy. Reduce memory use when opening, saving and switching large projects.
- Save multiple batch results as one ZIP and control layer order, zoom and panning with the keyboard.

## Changes in RC2

- Reopen projects with legacy layer names. Keep project downloads within the loader’s size limit. Verify IndexedDB recovery after the app goes offline.
- Protect unsaved edits, keep separate recovery copies across tabs and recover from an interrupted offline upgrade.
- Preserve masked pixels during safe layer merges. Verify layered PNG and JPEG exports, active-layer sizing, print layouts, keyboard handling and simulated touch input.
- Correct Highlights, Shadows and Vibrance on new edits. Preserve older projects with per-layer rendering versions and an undoable update.
- Cancel provisional drawing when a pinch begins. Restore Alt-click sampling, redo and paste in place.
- Paint layer masks, draw linear gradients, and adjust brush and eraser hardness, opacity and pen pressure.
- Preserve PSD stacking, opacity and raster masks. Verify exported image signatures and explain when WebP is unavailable.
- Move Gaussian Blur and Sharpen to a worker for layers of at least 262,144 pixels. Keep a synchronous fallback and reject stale results.
- Improve small-screen layout, keyboard focus and seven-language coverage. See the [user guide](docs/user-guide.md) and [deployment guide](docs/deployment.md).

## Next in order

1. Keep the [two-tab and storage checks](docs/release/project-compatibility.md#two-tabs-and-storage-limits) running alongside [interrupted editing and color profile checks](docs/release/project-compatibility.md#interrupted-editing-and-color-profiles). The [large-project optimization cycle](docs/release/large-image-and-psd.md#saving-a-masked-project-before-undo-without-workers) is complete. Retain the 16 MP tests for regressions. Browsers without workers can still reach the memory limit. Revisit tuning when a new failure or device measurement identifies where to focus.
2. Track the intermittent Chromium PNG timeout in both the [continuous and split PSD checks](docs/release/large-image-and-psd.md#run-the-checks). Improve [PSD compatibility](docs/release/project-compatibility.md#still-open) for mixed strokes on translucent edges, combined child and group masks, and document adjustments over transparency. Reduce remaining color differences in mixed hue ranges. Obtain a real export for the placeholder composite.
3. Repeat the [upgrade from the installed RC2 app](docs/release/project-compatibility.md#upgrade-from-the-shipped-rc2-app) at the deployment origin using native shortcuts and a network disconnect. Run the [large-image checks](docs/release/large-image-and-psd.md) on older hardware and the [desktop checks](docs/release/desktop-accessibility-languages.md) with the native Firefox picker and physical printers. Keep iOS Safari and Android Chrome open until devices are available.
4. Follow up the automated seven-language, focus and keyboard checks with independent native-speaker review, real pen testing and screen-reader sessions. Triage failures before proposing a stable release.
5. Collect RC3 feedback and repeat [dependency checks](RELEASE_CHECKLIST.md#required-local-checks) when offline build tools change. Apply the [release checklist](RELEASE_CHECKLIST.md) and record a separate decision before any stable promotion.

## Planning history

The following phases preserve the original scope and design ideas. Some details remain proposals. Use the [user guide](docs/user-guide.md) for implemented workflows and the validation matrix for tested behavior.

<details>
<summary>Original feature phases and later extensions</summary>

## Phase 1: Core Tool Gaps (v0.2.0) — ✅ COMPLETED
*Goal: Cover the basic toolset users expect from any image editor.*

### 1.1 Eraser Tool
- New `ToolType: 'eraser'`
- Reuse brush infrastructure (continuous strokes, size slider)
- Uses `ctx.globalCompositeOperation = 'destination-out'`
- Shares BrushSettings panel with a mode toggle (paint/erase)
- Keyboard shortcut: `E`

### 1.2 Fill (Paint Bucket) Tool
- New `ToolType: 'fill'`
- Flood fill algorithm with tolerance slider
- Shares color picker with brush
- Settings panel: color, tolerance (0-100), contiguous toggle
- Keyboard shortcut: `G`

### 1.3 Eyedropper (Color Picker) Tool
- New `ToolType: 'eyedropper'`
- Click canvas to sample pixel color
- Sets `editor.brushColor` and `editor.textColor`
- Shows sampled color in status bar
- Keyboard shortcut: `I`

### 1.4 Rectangle Selection Tool
- New `ToolType: 'select'`
- Marching ants animation on selection rect
- Selection state in editor store (selectionRect)
- Enables cut/copy/paste operations
- Keyboard shortcut: `M`

### 1.5 Copy / Cut / Paste
- `Ctrl+C` — copy selected region as ImageData
- `Ctrl+X` — copy + erase selection to transparent
- `Ctrl+V` — paste as new layer (from clipboard ImageData or external image)
- `Ctrl+Shift+V` — paste in-place (same position as copied)
- Works with browser clipboard (paste image from screenshot, etc.)

### 1.6 Flip Operations
- `editor.flipHorizontal()` — mirror all layers on X axis
- `editor.flipVertical()` — mirror all layers on Y axis
- Add buttons to toolbar (or Image menu)
- Push to history

### 1.7 Layer Merge / Flatten
- `editor.mergeDown()` — merge active layer into the one below
- `editor.flattenAll()` — flatten all layers into single layer
- Add buttons to LayerPanel (merge down icon, flatten icon)
- Push to history

**Files to create/modify:**
- `src/lib/canvas/floodfill.ts` (new)
- `src/lib/canvas/selection.ts` (new)
- `src/lib/components/EraserSettings.svelte` (or extend BrushSettings)
- `src/lib/components/FillSettings.svelte` (new)
- `src/lib/components/SelectionSettings.svelte` (new, minimal)
- Modify: `types.ts`, `editor.svelte.ts`, `CanvasArea.svelte`, `Toolbar.svelte`, `LayerPanel.svelte`, `App.svelte`

---

## Phase 2: Filter & Adjustment Expansion (v0.3.0) — ✅ COMPLETED
*Goal: Match the filter/adjustment depth of miniPaint's basic set.*

### 2.1 Additional Adjustments
- **Hue** — shift hue 0-360°
- **Temperature** — warm/cool color shift
- **Vibrance** — selective saturation (boosts less-saturated colors more)
- **Exposure** — gamma-based exposure adjustment
- **Highlights/Shadows** — tone mapping for bright/dark regions
- Extend `AdjustmentValues` interface and `applyAdjustments()`
- Add sliders to AdjustmentsPanel (collapsible sections)

### 2.2 Filter Improvements
- **Gaussian Blur** — replace box blur with separable Gaussian (much faster)
- **Pixelate/Mosaic** — block averaging
- **Noise** — add random noise with intensity slider
- **Vignette** — darkened corners with radius and strength
- **Emboss** — directional emboss convolution kernel
- **Edge Detection** — Sobel operator
- **Solarize** — invert above threshold
- **Glow** — blurred copy composited with screen blend
- Extend `FILTER_PRESETS` array, add intensity parameter support

### 2.3 Filter Preview
- Show thumbnail previews of each filter on the current image
- Click to apply (current behavior stays)
- Optional: intensity slider before applying

**Files to create/modify:**
- `src/lib/filters/adjustments.ts` (extend)
- `src/lib/filters/presets.ts` (extend)
- `src/lib/filters/gaussian.ts` (new, separable Gaussian blur)
- `src/lib/components/AdjustmentsPanel.svelte` (extend)
- `src/lib/components/FiltersPanel.svelte` (extend with previews)

---

## Phase 3 — Shapes and drawing (v0.4.0, extended in RC2)
*Goal: Basic vector shape tools for design work.*

### 3.1 Rectangle Tool
- Click-drag to draw rectangle
- Settings: fill color, stroke color, stroke width, corner radius, fill toggle
- Renders directly to active layer (raster)

### 3.2 Ellipse/Circle Tool
- Click-drag to draw ellipse
- Same settings as rectangle
- Shift to constrain to circle

### 3.3 Line Tool
- Click-drag to draw line
- Settings: color, width, arrowheads toggle
- Shift to constrain to 0/45/90 degrees

### 3.4 Gradient Tool
- Linear gradient: click-drag to set direction
- Settings: color stops (start/end), angle
- Fill entire layer or selection

### 3.5 Custom Brush Improvements
- Brush hardness (soft/hard edges)
- Brush opacity
- Pressure sensitivity (Pointer Events API) for tablet support

**Files to create/modify:**
- `src/lib/canvas/shapes.ts` (new)
- `src/lib/components/ShapeSettings.svelte` (new)
- `src/lib/components/GradientSettings.svelte` (new)
- Modify: `types.ts`, `editor.svelte.ts`, `CanvasArea.svelte`, `Toolbar.svelte`

---

## Phase 4: Project Persistence & UX (v0.5.0) — ✅ COMPLETED
*Goal: Users can save and resume work. UX is polished.*

### 4.1 Project Save/Load (JSON)
- `editor.saveProject()` serializes layers, masks and adjustment metadata to JSON.
- `editor.loadProject(file)` validates the project and restores the editor state.
- Save Project downloads `900image-project-<timestamp>.json`.
- Autosave checks for changed projects with layers about every 30 seconds. A failed write retries on the same copy. Two tabs editing one checkpoint can keep separate versions.
- "Recover previous session" prompt on startup

### 4.2 Clipboard Paste (External)
- `Ctrl+V` pastes image from system clipboard (screenshots, copied images)
- Creates new layer from pasted image
- Works alongside internal copy/paste

### 4.3 Zoom Controls
- Zoom in/out buttons in status bar
- "Actual size" (100%) button
- "Fit to screen" button (already exists, add UI)
- Zoom percentage display (already exists)
- Keyboard: `Ctrl++`, `Ctrl+-`, `Ctrl+0`

### 4.4 Navigator / Minimap
- Small overview thumbnail in corner
- Shows current viewport position as a rectangle
- Click to jump to area
- Especially useful for large images with zoom

### 4.5 Grid & Rulers
- Toggle grid overlay (configurable size, e.g. 16px, 32px)
- Optional rulers on top and left edges
- Snap to grid toggle
- Keyboard: `Ctrl+'` to toggle grid

### 4.6 Image Information Panel
- Shows: dimensions, file size estimate, color depth, layer count, EXIF data
- Accessible from toolbar or status bar

**Files to create/modify:**
- `src/lib/utils/project.ts` (new, save/load)
- `src/lib/utils/storage.ts` (new, IndexedDB auto-save)
- `src/lib/components/Navigator.svelte` (new)
- `src/lib/components/Grid.svelte` (new or integrate into CanvasArea)
- `src/lib/components/ImageInfoDialog.svelte` (new)
- Modify: `editor.svelte.ts`, `CanvasArea.svelte`, `StatusBar.svelte`, `Toolbar.svelte`

---

## Phase 5 — Polish and hardening (ongoing)
*Goal: Production-quality, accessible, tested, ready for public repo.*

### 5.1 Error Handling
- Global error boundary (Svelte component)
- User-facing error toasts (non-blocking notifications)
- Graceful handling of: unsupported file format, image too large, canvas memory limits, export failure
- Try-catch around all canvas operations

### 5.2 Accessibility (a11y)
- Fix all Svelte a11y warnings:
  - Associate all `<label>` elements with controls (`for` attribute or wrapping)
  - Add ARIA roles to interactive divs (or replace with buttons)
  - Add keyboard handlers to click-only divs
  - Add `aria-label` to icon-only buttons
- Ensure full keyboard navigation (Tab order, focus indicators)
- Screen reader announcements for tool changes, layer operations
- High contrast mode support

### 5.3 Touch / Mobile Support
- Pointer Events API (replace MouseEvent with PointerEvent)
- Pinch-to-zoom (two-finger gesture)
- Touch drawing support
- Responsive layout (collapsible sidebar, mobile toolbar)
- Minimum target size 44px for touch

### 5.4 Unit Tests
- Vitest setup
- Test math utils (clamp, lerp, rectFromPoints, uuid)
- Test filter functions (grayscale, sepia, invert, blur, sharpen, adjustments)
- Test layer operations (create, duplicate, crop, resize, rotate)
- Test export (format, quality, resize)
- Test viewport (screenToCanvas, canvasToScreen, zoom, pan)
- Test project-file validation and undo/redo regressions
- Target: 80%+ coverage on `lib/` (excluding UI components)

### 5.5 Component Tests
- Svelte Testing Library
- Test Toolbar tool selection
- Test LayerPanel operations (add, delete, reorder, visibility, opacity)
- Test ExportDialog format/quality selection
- Test keyboard shortcuts

### 5.6 Performance Optimization
- Debounce render calls during brush strokes (requestAnimationFrame)
- OffscreenCanvas for compositing (where supported)
- Thumbnail caching (only regenerate on layer change, not every render)
- Image downscaling for large images during interactive operations
- Web Worker for heavy filter operations (blur, sharpen on large images)
- Profile and optimize hot paths

### 5.7 UI Polish
- Consistent icon set (Lucide icons via svelte-lucide or inline SVGs)
- Tooltip component for all toolbar buttons
- Loading indicators for async operations (image import, filter apply)
- Smooth transitions (Svelte transitions: fade, slide)
- Empty states with helpful guidance
- Dark theme refinement (contrast ratios, color consistency)

### 5.8 Internationalization (i18n)
- Svelte i18n setup (svelte-i18n or lightweight custom)
- Extract all user-facing strings
- English (default), Spanish, French, Portuguese, Arabic (RTL), Hindi, Swahili
- Language switcher in the status bar
- Aligns with 900 Labs mission (developing economies focus)

**Files to create/modify:**
- `src/lib/components/ErrorBoundary.svelte` (new)
- `src/lib/components/Toast.svelte` (new)
- `src/lib/utils/i18n.ts` (new)
- `src/lib/locales/en.json`, `es.json`, `fr.json`, etc. (new)
- `vitest.config.ts` (new)
- `src/lib/__tests__/` (new directory with test files)
- Modify: all components (a11y fixes, i18n strings, Pointer Events)

---

## Phase 6 — Advanced feature goals (v0.7.0 onward)
*Goal: Feature parity with miniPaint's core offering.*

### 6.1 Free Rotate / Arbitrary Angle
- Rotate layer by any angle (slider + drag handle)
- Rotate canvas by any angle
- Bicubic interpolation for better quality

### 6.2 Clone Stamp Tool
- Alt+click to set source point
- Drag to paint from source
- Brush size and hardness settings
- Keyboard shortcut: `S`

### 6.3 Magic Wand Selection
- Select contiguous pixels by color similarity
- Tolerance slider
- Anti-alias toggle
- Enables selective editing (adjustments/filters on selection only)

### 6.4 Layer Masks
- Add a mask to a pixel layer and select Hide or Reveal
- Enable Paint mask and brush on the mask without changing the image
- Mask thumbnail in LayerPanel
- Toggle mask on/off

### 6.5 Adjustment Layers
- Non-destructive adjustment layers (brightness/contrast/saturation)
- Affects all layers below
- Can be re-edited at any time
- Delete to remove effect

### 6.6 PSD Import (Basic)
- Parse PSD file structure (ag-psd library or custom parser)
- Import layers with positions, opacity, blend modes
- Rasterize smart objects and text layers
- Preserve layer names

### 6.7 Batch Processing
- Apply same operation to multiple images
- Resize, format conversion, watermark, filter
- Queue-based UI

### 6.8 Print Support
- Print preview dialog
- Paper size selection (A4, Letter, Legal)
- DPI settings
- Margins and centering

---


</details>

## Readiness for v1.0

- [x] Contributor and support documents, security reporting, issue and pull request templates, and GPL-3.0-or-later licensing
- [x] Automated type checks, tests, PWA build and repeatable browser workflows
- [x] Screenshots, keyboard reference, user guide and root-path deployment instructions
- [x] Initial editor script below 150 kB gzipped with a separate lazy PSD parser
- [ ] Verify desktop and mobile workflows, offline installation, export fidelity and printing
- [x] Record constrained rejection measurements for PNG, JPEG and WebP across three engines
- [ ] Verify older-device performance on realistic documents
- [ ] Review accessibility with assistive technology and verify translations with native speakers
- [x] Document [architecture](docs/architecture.md) and measure [library coverage](docs/release/0.9.0-rc.3-validation-matrix.md) against the 80% target
- [x] Raise library branch coverage above 80% with export and PSD import tests
- [x] Clear the four RC2 build dependency findings and verify the generated offline files against RC2
- [ ] Review project settings before the stable release
- [ ] Confirm deployment, distribution assets and final release notes
