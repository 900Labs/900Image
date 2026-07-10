# 900Image — Post-MVP Roadmap to Public Release

## Current State (v0.9.0-rc.1)

### What works
- **Layers**: add, delete, duplicate, rename, reorder (drag), visibility, opacity, 12 blend modes, merge down, flatten all
- **Layer masks**: paint black/white to hide/reveal, mask thumbnail, toggle on/off
- **Adjustment layers**: non-destructive adjustments affecting layers below, re-editable
- **Tools**: move, crop, brush (color + size), eraser, fill bucket (tolerance), eyedropper, clone stamp, text (font, size, color, bold, italic), rectangle/ellipse/line shapes (stroke/fill, width, corner radius), rectangle selection, magic wand (tolerance)
- **Copy/Cut/Paste**: internal clipboard + external paste from system clipboard
- **Adjustments**: brightness, contrast, saturation, hue, temperature, vibrance, exposure, highlights, shadows (live preview, reset, commit)
- **Filters**: grayscale, sepia, invert, Gaussian blur, sharpen
- **Transform**: resize canvas (aspect lock), rotate 90° CW/CCW, free rotate by arbitrary angle (canvas or layer)
- **Export**: PNG, JPEG, WebP with quality + resize-on-export + flatten option
- **Batch processing**: resize, format conversion, adjustments on multiple images
- **Print**: paper sizes, orientation, fit mode, margins, live preview
- **PSD import**: layers, opacity, blend modes, masks preserved (via ag-psd)
- **Project save/load**: validated JSON serialization + IndexedDB autosave with session recovery; projects embed PNG layer data and cannot reference external images
- **Resource guardrails**: canvas, file, layer, aggregate decoded-memory, adjustment-work, batch-output, parser, text, and pre-allocation history limits for low-memory devices
- **Undo/redo**: memory-budgeted snapshot history, up to 50 steps (including brush/eraser/clone strokes, layer settings, moves, shapes, and adjustments)
- **Navigator**: minimap with click-to-jump
- **Zoom controls**: zoom in/out, actual size, fit to screen (buttons + keyboard)
- **Grid**: toggle grid overlay, configurable size, snap-to-grid
- **Image info**: dimensions, file size estimate, layer count
- **Toast notifications**: non-blocking success/error messages
- **i18n**: 7 languages (English, Spanish, French, Portuguese, Arabic RTL, Hindi, Swahili)
- **Accessibility**: all a11y warnings resolved (labels, ARIA roles, keyboard handlers, self-closing tags)
- **Tests**: 119 tests across 15 test files (math, filters, adjustments, viewport, flood fill, magic wand, renderer, batch, PSD/project validation, history, i18n, toast)
- **PWA**: offline caching, installable
- **Keyboard shortcuts**: full tool shortcuts + actions (undo/redo, export, save, copy/cut/paste, zoom, grid)
- **CI**: GitHub Actions (type check + build + test)

### Remaining gaps for v1.0 public release
- Cross-browser/mobile testing verification is still manual and not documented with screenshots
- Responsive layout can be improved for narrow phones and small tablets
- No gradient tool
- No brush hardness/opacity/pressure sensitivity
- No Web Worker for heavy filter operations
- No screenshots/GIFs in README
- Optional heavy parsers should stay code-split so the initial editor bundle remains small

---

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

## Phase 3: Shapes & Drawing (v0.4.0) — ✅ COMPLETED (except gradient tool)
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
- `editor.exportProject()` — serialize layers (base64 image data + metadata) to JSON
- `editor.importProject(json)` — deserialize and restore
- Save to file (`900image-project.json`) or localStorage (auto-save)
- Auto-save to IndexedDB every 30 seconds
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

## Phase 5: Polish & Hardening (v0.6.0) — ✅ PARTIALLY COMPLETED (a11y, tests, i18n, toasts, limits, project validation, and error fallback done; mobile verification and worker perf pending)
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
- Language switcher in toolbar/settings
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

## Phase 6: Advanced Features (v0.7.0+) — ✅ COMPLETED (6.1–6.8 all done)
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
- Add mask to layer (white = visible, black = hidden)
- Paint on mask with brush tool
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

## Release Checklist (for v1.0.0 public release)

### Repository
- [ ] Clean git history, conventional commits
- [ ] `CHANGELOG.md` with all versions
- [ ] `CODE_OF_CONDUCT.md`
- [ ] `SECURITY.md`
- [ ] `SUPPORT.md` (where to report issues, how to get help)
- [ ] GitHub repo settings: description, topics, homepage URL
- [ ] GitHub Releases with built assets
- [ ] GitHub Actions CI: check + build + test on PR
- [ ] GitHub Actions CD: auto-deploy to GitHub Pages on main push
- [ ] Issue templates (bug report, feature request)
- [ ] Pull request template
- [ ] Discussions enabled
- [ ] Project board for issues

### Documentation
- [ ] README with screenshots/GIFs
- [ ] User guide (docs/ or wiki)
- [ ] Keyboard shortcuts reference
- [ ] Architecture overview for contributors
- [ ] Deployment guide (GitHub Pages, Netlify, self-host)
- [ ] Changelog

### Code Quality
- [ ] All tests passing (80%+ coverage)
- [ ] `npm run check` passes with no errors
- [ ] `npm run build` passes with no warnings
- [ ] No `console.log` in production code
- [ ] No hardcoded values (magic numbers documented)
- [ ] Consistent code style (Prettier + ESLint)
- [ ] All a11y warnings resolved

### Testing
- [ ] Cross-browser: Chrome, Firefox, Safari, Edge
- [ ] Mobile: iOS Safari, Android Chrome
- [ ] Large images near the documented 16MP limit performance test
- [ ] Offline mode verified (service worker)
- [ ] PWA install verified on desktop and mobile
- [ ] Export quality verified (PNG/JPEG/WebP)

### 900 Labs Alignment
- [ ] GPL-3.0-or-later license
- [ ] No telemetry, no analytics, no external requests
- [ ] Works fully offline
- [ ] Initial editor bundle < 150KB gzipped
- [ ] Runs on 5-year-old hardware
- [ ] Consistent with 900Invoice/900Word branding
- [ ] Listed on 900 Labs website

---

## Effort Estimates

| Phase | Scope | Est. Effort | Priority |
|-------|-------|-------------|----------|
| 1 | Core tool gaps (eraser, fill, eyedropper, selection, copy/paste, flip, merge) | 2-3 days | High |
| 2 | Filter & adjustment expansion | 1-2 days | High |
| 3 | Shapes & drawing | 2-3 days | Medium |
| 4 | Project persistence & UX | 2-3 days | High |
| 5 | Polish & hardening (a11y, tests, mobile, i18n) | 3-5 days | High |
| 6 | Advanced features (masks, PSD, magic wand, clone stamp) | 5-10 days | Medium |

**Total to v1.0:** ~15-25 days of focused development

---

## Recommended Sequence

1. **Phase 1** (core tools) — users can't do basic editing without these
2. **Phase 5.1-5.2** (error handling + a11y) — fix the most visible quality issues early
3. **Phase 4.1** (project save/load) — critical for real use
4. **Phase 2** (filters) — quick wins, high perceived value
5. **Phase 4.2-4.5** (clipboard, zoom, navigator, grid) — UX completeness
6. **Phase 5.3-5.5** (mobile, tests, performance) — hardening
7. **Phase 3** (shapes) — nice-to-have, expand creative capability
8. **Phase 5.8** (i18n) — align with 900 Labs mission
9. **Phase 6** (advanced) — post-v1, drive adoption
