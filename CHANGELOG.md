# Changelog

All notable changes to 900Image are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.9.0-rc.3] - 2026-12-29

This prerelease adds live clipping, improves Photoshop import and protects recovery copies after interrupted saves. **RC2 cannot open version 3 projects.** Keep a copy of the original before using clipping, Lighter Color or Darker Color. See the [RC3 validation matrix](docs/release/0.9.0-rc.3-validation-matrix.md) for known limits and remaining checks.

### Added
- Import supported stacks of Brightness/Contrast, Curves, Hue/Saturation with Colorize, Invert and Exposure from 8-bit RGB PSDs as pixel layers with editable masks. Preserve the order of supported adjustments inside pass-through groups and above opaque artwork.
- Preserve supported nested Normal and Screen groups with a visible composite above the original hidden raster layers. This includes adjustments inside masked Pass Through subgroups.
- Keep a simple isolated group’s adjustment and following clipped paint on the same raster base.
- Import supported drop shadows and solid inside, centered and outside strokes as separate pixel layers. Keep eligible pairs of inside and outside strokes clipped to the original base.
- Import supported gradient and pattern outlines as separate **/ Stroke** layers. Check linked patterns against the saved Photoshop image before adding them.
- Import supported linear and reflected PSD gradient overlays as pixel layers and carry nested group masks onto editable layers.
- Choose Lighter Color or Darker Color in all seven languages. Either mode requires project version 3, including on hidden layers. RC2 cannot open these projects.
- Clip paint to the visible area of the layer beneath it. Keep clipping editable through Undo, Save, Load and offline recovery. **Clipped projects use version 3 and require a newer editor than RC2.**
- Recover simple solid-color vector paths from layered PSDs as separate pixel layers when raster data is missing.
- Pan and zoom from the keyboard, reorder layers with Alt and the arrow keys, and turn off single-letter shortcuts in the status bar.
- Compare local artwork to reference images and test installed upgrades from the published RC2 archive. See the [compatibility results](docs/release/project-compatibility.md).
- Keep the chosen language and shortcut preference across offline reloads when browser storage is available.

### Fixed
- Preserve solid color overlays on supported clipped Photoshop layers. Keep rectangular borders visible above the clipped paint and apply the base mask once.
- Follow the outer edge and holes of supported fading Photoshop shapes with a one-pixel inside or outside stroke. The outline and original paint remain separately editable.
- Restore the coverage of three-pixel centered strokes on supported fading raster layers in Photoshop files. Hide the stroke to reveal the original paint.
- Keep the inner part of a three-pixel solid outside stroke opaque on supported fading raster shapes in Photoshop files. The original paint and the outline remain separately editable.
- Keep rapid project saves and PNG exports from overrunning the browser’s download limit. Download multiple batch results as one ZIP or save an individual image from its row.
- Release temporary image data between batches of older recovery copies. When a background worker cannot start, save eligible large projects one layer or mask at a time. For a single masked layer, finish the mask first and release temporary PNG data in batches.
- Reduce memory use when restoring several large masked projects and undoing the last switch. Supported browsers scan older copies and decode eligible projects in separate workers.
- Prepare eligible large project downloads in a short-lived worker. Prevent another Save, Undo or Redo from starting during encoding and keep later edits marked as unsaved.
- Rebuild the first large mask before reading the current project during Undo and Redo. Stop the switch if the browser reports a lost canvas context.
- Speed up Undo for large masked projects and store exact repeating color patterns once per strip. Keep the saved pixels and file format unchanged.
- Release temporary images sooner when loading or restoring large projects with plain RGBA layers and masks. Keep the existing loader for PNGs with embedded color profiles.
- Reuse temporary buffers when decoding large project images and assembling project downloads. Preserve the existing file format and browser fallbacks.
- Avoid scanning every recovery copy several times when you click **Recover projects** repeatedly. The next scan still picks up changes from other tabs.
- Use less Undo memory when switching between large projects, including solid fills and gradients where a color channel varies over a narrow range. Preserve partially transparent pixels and the same Undo limits.
- Reduce the memory Undo holds while saving large masked projects. Preserve the exact mask pixels, including partial transparency, and keep the same Undo limits.
- List large recovery copies using their date, dimensions and layer count in new browser profiles. Read older copies one at a time without migrating stored projects.
- Build large project downloads in smaller pieces to reduce memory use. The project format and 80 MiB limit stay the same.
- Reduce duplicate Undo data when switching between large projects. Each step keeps its own layer settings and remains subject to the same history limits.
- Keep Undo and Redo available for another attempt if reading pixels or rebuilding a canvas fails.
- Coordinate periodic saves across tabs when the browser supports Web Locks. Hiding or closing a tab still triggers an immediate save attempt.
- Stop Load and Restore if the browser reports losing a layer or mask during the switch. Keep the current project and its Undo and Redo history in place.
- Retry Save as soon as one image capture fails, even if another is still pending. The retry requires an unchanged project and an active download gesture.
- Keep the previous recovery copy if a layer or mask produces an empty PNG. A failed manual Save leaves the project marked as unsaved.
- Check large recovery writes before committing them. This protects new copies when a Chromium tab closes immediately after saving.
- Retry a failed autosave on the same recovery copy. If two tabs edit the same checkpoint, keep both versions.
- Avoid an extra full-size canvas when exporting a single visible, unmasked raster layer that fills the document at full opacity with Normal blending. Keep resized exports on the original rendering path.
- Reduce peak memory when opening or recovering large projects. Release temporary layer and mask canvases if loading fails or an edit makes the incoming project stale.
- Reduce hue shifts when a PSD adjustment combines a targeted lightness change with a saturation boost.
- Reduce excess opacity where Normal layers overlap under soft group masks or a supported partially transparent group mask.
- Smooth solid stroke corners, follow fading vector outlines and keep both strokes on supported translucent raster layers.
- Reduce color differences around rasterized text near faint shadows when the saved PSD image confirms how the text blends into a uniform background.
- Avoid applying antialiased vector edges twice when the stored layer and mask prove that coverage is already present.
- Preserve PSD Color Burn, Color Dodge, Hard Light and Soft Light when the file uses spaces in their names.
- Prevent gradual color shifts when repeatedly opening and saving translucent PNG layers in affected WebKit and Firefox builds.
- Keep the base layer's alpha when applying clipped paint. Preserve separate masks and hide clipped content when its base is hidden or missing.
- Open the saved composite when PSD records contain no editable raster. Preserve partially transparent colors and flag complex designs that may differ from the original in all seven languages.
- Keep keyboard focus in dialogs and return it to the initiating control. Improve keyboard operation of Batch, layer masks, adjustments and history.
- Improve dialog contrast, accessible names and control sizes. Correct translations in all seven languages and isolate mixed-direction filenames in Arabic.
- Show Command hints on macOS and recognize physical letter keys on Arabic and Devanagari layouts outside text entry.
- Keep layers inside hidden PSD groups hidden. Apply group opacity to each imported child and recover a separate raster mask when the primary mask has no pixels and no active vector mask is present.
- Check PSD channel depth and editable mask sizes before allocating layers. Reduce memory pressure during Undo on large layers and release temporary rendering, export and replaced canvases.
- Prevent a shape preview from entering Undo or Redo history or overwriting another layer when the selection changes during a drag.

### Security
- Update the development dependencies `parse5` to 8.1.1 and `semver` to 6.3.2. Both npm audits passed and the production ZIP remained byte-identical.
- Updated the offline build tools to use `glob` 14.0.9 and `minimatch` 11.0.12. This clears the four moderate npm audit findings recorded for RC2. That dependency update alone left the generated editor and service worker unchanged.

## [0.9.0-rc.2] - 2026-12-12

This prerelease adds project recovery, new editing controls and offline upgrade checks. See the [validation matrix](docs/release/0.9.0-rc.2-validation-matrix.md) for test results and remaining device checks.

### Added
- Separate project recovery copies, a recovery chooser and warnings when closing or replacing unsaved work.
- Two-color linear gradients, brush and eraser hardness, opacity and optional pen pressure for size.
- Paintable layer masks with Hide and Reveal controls, collapsible mobile panels and keyboard navigation for dialogs.
- Installed app tests for offline editing, recovery and an interrupted upgrade from RC1 with live adjustments.
- Library coverage reports, an [architecture guide](docs/architecture.md) and browser tests for file limits, undo and redo, multiple tabs, print layouts, keyboard and touch input.
- A layered PSD fixture, production browser checks, screenshots, a [user guide](docs/user-guide.md) and [deployment instructions](docs/deployment.md).

### Changed
- A live adjustment layer with nonzero corrected Highlights, Shadows or Vibrance settings requires project version 2. **RC1 cannot open version 2 files.** Keep an original copy before choosing **Update controls**. Other projects still save as version 1. See [project compatibility](docs/user-guide.md#sharing-with-an-older-editor).
- Gaussian Blur and Sharpen use a worker for larger layers when available.
- Seven languages now cover editor settings, dialogs, tooltips and app diagnostics.
- Updated Vite to 8.2.6 and Vitest and its coverage adapter to 4.1.12 while retaining the supported Node.js versions and browser targets.

### Fixed
- Highlights and Shadows now change gradually in either direction around zero. Increasing Vibrance boosts muted colors. Existing adjustment layers keep their original appearance until you choose **Update controls**.
- Restoring or discarding a recovery copy checks for newer edits from another tab. Starting fresh leaves other copies intact.
- Merge Down respects masks and opacity and blocks combinations that depend on the layers below. Active-layer resizing preserves the layer's aspect ratio.
- Print starts after the popup image loads under the app's content security policy. Keyboard layer rename restores focus on Enter or Escape.
- JPEG import uses the browser's image orientation once. Vignette now shades opposite corners equally.
- Projects with empty or overlong layer names can reopen. Downloads enforce the same 80 MiB limit as project loading.
- Switching from drawing to pinch zoom cancels the provisional stroke. Alt-click sets the Clone Stamp source, and shifted redo and paste shortcuts work with uppercase keys.
- Layered PSD import respects stacking order, opacity and raster mask coverage.
- Single and batch exports check output signatures and disable WebP when the browser lacks an encoder.

## [0.9.0-rc.1] - 2026-07-10

### Added — Security and Community Readiness
- Repository-wide security and quality audit with a durable public summary
- Shared 256 MiB decoded-document and batch-output budgets
- Aggregate adjustment-render work limits and pre-allocation history admission
- Weekly Dependabot updates for npm and GitHub Actions
- Mission-led README, expanded contribution guidance, and documented security invariants
- Regression coverage for project layers/masks, PSD structure, history allocation, transform preservation, and bounded flood fill

### Changed
- PSD import now validates raw structure and cumulative pixels before decoding bitmap data, then releases parser canvases layer by layer
- Flood fill and magic wand now use fixed-size typed-array queues with enqueue deduplication
- Text insertion is limited to 10,000 characters and 100 lines
- Project transforms preserve layer IDs, masks, adjustment metadata, opacity, visibility, and blend modes

### Fixed — Security and Data Integrity
- Prevented compact project files from composing valid per-layer limits into multi-gigabyte retained canvas requests
- Prevented undo/redo snapshots from allocating or retaining entries above the configured memory budget
- Prevented multi-file raster imports, PSD conversion, layer duplication, masks, paste, resize, crop, and rotation from bypassing aggregate document limits
- Corrected resize geometry for positioned layers
- Preserved masks and non-destructive adjustment-layer state across crop, resize, rotate, and flip operations

### Added — Release Hardening
- Central resource limits for canvas dimensions, total pixels, image files, PSD files, project files, layer count, batch size, and history memory
- Strict project-file validation that rejects malformed JSON, external image URLs, invalid blend modes, oversized layer data, and mismatched embedded PNG dimensions
- Project save/load now preserves masks and adjustment-layer metadata
- User-facing error handling for image/PSD import, project load/save, export, print, batch processing, and autosave failures
- Global runtime error fallback with a reload action
- Regression tests for project validation, import validation, PSD blend-mode normalization, and undo/redo history

### Fixed
- Undo/redo now restores the most recent undone edit and preserves layer IDs during history restoration
- Layer setting changes and layer moves now participate in undo history
- Layer opacity slider previews no longer create an undo history entry for every input tick; each committed drag/change is one undo step
- Adjustment slider live previews are throttled to animation frames while preserving final apply behavior
- Autosave recovery prompts now require a validated project payload, and the autosave interval is cleaned up with the app lifecycle
- Toolbar image import is capped by batch and layer limits and restricted to explicit supported file types
- Snap-to-grid now affects pointer-based crop, selection, move, drawing, shape, and text placement tools
- PSD import now rejects deeply nested groups and falls back to normal blend mode for unsupported PSD-specific blend modes
- Shape commits and destructive adjustment commits now snapshot the pre-edit state correctly
- Export downloads now use blobs instead of data URLs to reduce memory pressure
- PWA manifest no longer references missing PNG icon files
- PSD parser now lazy-loads so the initial editor bundle stays small

## [0.8.0] - 2025-01-15

### Added — Phase 6: Advanced Features
- Free rotate by arbitrary angle (canvas or active layer) with live preview
- Clone stamp tool (Alt+click to set source, paint to clone)
- Magic wand selection (flood fill by color similarity with tolerance)
- Layer masks (paint black/white to hide/reveal, mask thumbnail, toggle)
- Adjustment layers (non-destructive, affects layers below, re-editable)
- PSD import (layers, opacity, blend modes, masks via ag-psd)
- Batch processing (resize, format conversion, adjustments on multiple images)
- Print support (paper sizes, orientation, fit mode, margins, live preview)

### Added — Phase 5: Polish & Hardening
- Toast notifications (non-blocking success/error messages)
- Internationalization (7 languages: English, Spanish, French, Portuguese, Arabic RTL, Hindi, Swahili)
- Vitest test suite (92 tests across 10 files)
- Accessibility fixes (all svelte-check a11y warnings resolved)
- GitHub Actions CI workflow

### Added — Phase 4: Project Persistence & UX
- Project save/load (JSON serialization)
- IndexedDB autosave with session recovery
- Navigator minimap with click-to-jump
- Zoom controls (in/out, actual size, fit to screen)
- Grid overlay with configurable size and snap-to-grid
- Image info dialog (dimensions, file size, layer count)

### Added — Phase 3: Shapes & Drawing
- Rectangle tool (stroke/fill, stroke width, corner radius)
- Ellipse tool (Shift to constrain to circle)
- Line tool (Shift to constrain to 0/45/90 degrees)

### Added — Phase 2: Filter & Adjustment Expansion
- Hue, temperature, vibrance, exposure, highlights, shadows adjustments
- Collapsible advanced adjustments panel

### Added — Phase 1: Core Tool Gaps
- Eraser tool (shares brush infrastructure)
- Fill (paint bucket) tool with tolerance slider
- Eyedropper tool
- Rectangle selection tool with marching ants
- Copy/cut/paste (internal clipboard + external paste)
- Flip horizontal/vertical
- Layer merge down and flatten all

### Fixed
- Brush, eraser, and clone stamp now properly push history for undo
- Adjustment layers now correctly affect layers below (not above)
- Batch dialog drop now appends files instead of replacing
- All self-closing HTML tags corrected for non-void elements
- Non-reactive `$state` warnings in CanvasArea and Navigator
- TypeScript composite project configuration (tsconfig.node.json)

## [0.1.0] - 2024-12-01

### Added — Initial MVP
- Layers: add, delete, duplicate, reorder, visibility, opacity, 12 blend modes, rename
- Tools: move, crop, brush, text
- Adjustments: brightness, contrast, saturation
- Filters: grayscale, sepia, invert, box blur, sharpen
- Transform: resize canvas, rotate 90° CW/CCW
- Export: PNG, JPEG, WebP with quality control
- Undo/redo: snapshot-based, 50 steps
- PWA: offline caching, installable
- Keyboard shortcuts for tools and actions
