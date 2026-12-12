# Maintainer Architecture Guide

900Image is a static Svelte 5 application. The browser owns the document model, pixel operations, project files, and recovery data. Vite builds the app and PWA assets. There is no application backend.

## Runtime flow

`src/main.ts` mounts `src/App.svelte`. The app composes the toolbar, canvas, inspector panels, and dialogs. Components translate user input into methods on the shared `editor` store in `src/lib/stores/editor.svelte.ts`.

```mermaid
flowchart LR
  UI[App and editor components] --> Store[Editor store]
  Store --> Layers[Layer canvases and metadata]
  Layers --> Renderer[Canvas renderer]
  Renderer --> View[Canvas surface]
  Store --> Project[Project and recovery storage]
  Layers --> Output[Export and print]
  Store --> Worker[Large blur and sharpen worker]
```

Keep components focused on controls and input handling. Put document mutations, admission checks, history boundaries, and state updates in the editor store or the owning utility. `CanvasArea.svelte` maps pointer and keyboard input through `Viewport` and calls editor operations.

## Document and rendering model

`src/lib/types.ts` defines the document types. Each raster layer in `src/lib/canvas/layer.ts` owns a canvas and 2D context plus its position, visibility, opacity, blend mode, optional mask, and adjustment metadata. Masks are separate canvases. Adjustment layers hold values that the renderer applies to the layer range below them.

`src/lib/canvas/renderer.ts` composites visible layers in array order. It applies masks with canvas compositing, then opacity and blend modes. It renders adjustment ranges through temporary canvases. Keep rendering free of document mutation so the same composite path can support screen display, flattening, export, and print.

## Editing and history

The editor store is the document mutation boundary. Add a store operation when a new UI action changes pixels or layer metadata. Preserve the existing sequence for undoable edits by capturing history before mutation, applying the edit, updating thumbnails or revision state where needed, and requesting a render.

History snapshots include pixel data, masks, layer metadata, active layer, and canvas dimensions. Brush and pointer gestures use a shared gesture snapshot so one stroke forms one undo step. Keep pre-capture size checks intact. Undo and redo stacks each have limits of 50 steps and 256 MiB in `src/lib/utils/limits.ts` and `editor.svelte.ts`.

The editor requests `willReadFrequently` on editable layers of at least 4,194,304 pixels (16 MiB of RGBA) because snapshots read the entire layer. A successful full replacement releases the outgoing layer and mask canvases. Undo and Redo recreate them from independent pixel data. Never release a canvas still shared with the new stack.

## Saving and recovery

`src/lib/utils/project.ts` serializes editable JSON. The editor tracks document replacements separately from edits. It rejects a delayed import if the user has edited the document while decoding. Starting a project download clears the unsaved indicator only for the same document and change version. Browsers cannot guarantee the download completed. Recovery and image export leave the unsaved indicator alone.

### Adjustment compatibility

The renderer passes each layer's `adjustmentVersion` to `applyAdjustments`. Version 1 preserves the original arithmetic, channel rounding and filter order. Version 2 uses signed tone changes weighted by luminance and a color boost that decreases with the existing RGB range. New layers and direct pixel edits use version 2. Duplication, transforms and history preserve the layer version. Updating a legacy layer is an explicit, undoable edit.

| Project file | Read and write rules |
|---|---|
| Version 1 | No layer version fields. On import, a live layer with nonzero Highlights, Shadows or Vibrance retains the original rendering. All other layers can use the current controls without changing the saved image. |
| Version 2 | Every adjustment layer must carry numeric `adjustmentVersion` 1 or 2. Raster layers omit it. The writer selects this format when any corrected layer uses one of the three controls, including hidden layers. Older readers reject this format. |

Keep the rendering version outside `adjustmentValues`. Both rendering and resource checks use the slider values to detect whether an adjustment has an effect. Downloads and IndexedDB snapshots use the same project serializer. The IndexedDB schema version is independent of the file version.

`App.svelte` requests a checkpoint every 30 seconds, on becoming hidden and on page exit. `RecoverySession` in `src/lib/utils/recovery.ts` serializes overlapping requests, skips unchanged documents and waits for edits to be committed before saving. A final asynchronous write can be interrupted. The browser controls whether the close warning appears.

`src/lib/utils/storage.ts` uses database `900image`, version 1, store `projects`. New copies use `autosave:<uuid>`. The chooser validates one record at a time and retains metadata. Restoring the legacy `autosave` key leaves it intact. On the next edit, the restored document gets a separate key.

The store compares the selected timestamp and writes or deletes within one read/write transaction. A stale selection cannot discard a newer copy. If another tab already saved changes to a restored project, the second writer forks its copy. A user can remove copies individually. Avoid automatic pruning that would erase unrelated work.

## Resource admission and untrusted input

`src/lib/utils/limits.ts` is the shared source for dimensions, file sizes, layer count, aggregate decoded memory, adjustment work, batch output, and history budgets. A canvas is limited to 8,192 pixels per side and 16 million pixels. A document is limited to 40 layers and 256 MiB of decoded layer and mask data. Adjustment work is limited to 48 million canvas-pixels per effective adjustment stack. Raster files are capped at 50 MiB, PSD files at 100 MiB, loaded and saved project files at 80 MiB, and batch output at 256 MiB across at most 50 inputs.

For new allocations, validate dimensions before creating canvases and count the allocation together with the existing document. Include masks when they allocate pixel surfaces. Validate adjustment work separately. The project validator and editor store contain aggregate examples. Count every layer and mask together before admitting a project.

Raster imports check file type, size, and signature before browser decode, then check decoded dimensions. PSD parsing is loaded dynamically. The importer reads raw channel data, checks structure and cumulative layer and mask costs before conversion, then releases parser canvases as layers are copied. Project files accept embedded PNG data, validate its dimensions against project metadata, and reject external image URLs.

PSD import checks two separate 256 MiB totals. The first estimates decoded buffers at 4 bytes per pixel for 8-bit RGBA, 5 for 8-bit CMYK and 8 or 16 for 16-bit or 32-bit channels. The second counts editable RGBA canvases including each retained mask at the full size of its layer. Actual browser memory also includes temporary copies, history and the display. The importer prefers a primary raster mask with pixels and can use the separate real mask when there is no active vector mask. Both checks use the same mask choice as the decoder.

Only layers with color channel data count as editable rasters. If none qualify, the importer reads the embedded composite after checking the decoded size. The 8-bit path uses the original transparency flag to remove the white matte. A separate [project comparison](release/project-compatibility.md) checks initial appearance and persistence independently.

The layer stack is flat. Each imported leaf carries its ancestor names, visibility and multiplied opacity. See the [user guide](user-guide.md) for differences from isolated group compositing.

## Outputs and background work

Single-image export, batch processing, and PSD or project loading live in `src/lib/utils/`. Single and batch raster outputs share `src/lib/utils/canvas-encoder.ts`. Keep its MIME and signature verification before assigning a download extension. Browsers can silently substitute PNG for WebP. The UI probes encoder support and disables WebP when the browser cannot produce valid WebP data.

The renderer releases temporary mask and adjustment canvases after drawing. Single-image export releases temporary composites and resized canvases once their consumers finish, including on encoding errors. The active layer stays available for editing.

Blur and sharpen use `src/lib/filters/filter-worker.ts` at 262,144 pixels or more. The worker transfers the pixel buffer. The editor checks whether the active document state still matches before applying the returned pixels. Preserve the synchronous path for small images and the fallback when the worker cannot start. The [large-image and PSD checks](release/large-image-and-psd.md) verify a completed transfer and compare decoded output across both paths.

## Keyboard access and language

`src/App.svelte` manages modal focus and blocks editor shortcuts during text composition, field editing and modal interaction. Dialogs pass their trigger explicitly for browsers that leave clicked buttons unfocused. A control that disappears or becomes unavailable hands off keyboard focus to a related action. The startup recovery choice stays explicit.

`src/lib/utils/i18n.svelte.ts` validates the stored language against the seven catalogs and updates the document title, language, direction and diagnostics. The local storage keys `900image.locale` and `900image.toolShortcuts` are optional. A fresh profile uses English and enables single-letter tools. The settings survive reloads independently of IndexedDB recovery and the service worker cache.

## Tests and CI

Vitest uses jsdom and canvas mocks for fast unit and component tests. Tests under `src/lib/__tests__/` cover limits, project validation, history, rendering, gestures, filters, exports, and diagnostics. Canvas mocks cannot establish browser rendering or decoder behavior.

Run `npm run build` and `npm run fixtures:release` before the production browser checks. `npm run test:browser -- chromium firefox webkit` checks layout and imports, samples output pixels, exercises masks and history, waits for IndexedDB recovery, then verifies offline reload. The same script supports `chrome` and `msedge` channels.

`npm run test:accessibility -- chromium` checks keyboard focus, modal navigation, layer order, mask controls and recovery. `npm run test:languages -- chromium` checks all seven languages on wide and narrow layouts, then stops the server and checks offline reloads. See the [desktop validation record](release/desktop-accessibility-languages.md) for manual checks and limitations.

`npm run test:history -- chromium` checks eleven edits through the desktop UI. It captures the project Blob at the download link and compares project metadata and decoded layer pixels before and after each Undo and Redo. Only the save timestamp is excluded. `npm run test:recovery -- chromium` checks actual downloads against a restored copy after the next checkpoint, even when **Save** has cleared the unsaved indicator.

`npm run test:coverage` measures TypeScript under `src/lib/`, excluding tests, components and declarations. The report goes to `coverage/`. Browser scripts run separately. See the [RC2 matrix](release/0.9.0-rc.2-validation-matrix.md) for the recovery, layered export, print, input and offline upgrade commands.

CI in `.github/workflows/ci.yml` installs the locked dependencies on Node 22, then runs Svelte diagnostics, Vitest, production build, and the browser smoke matrix. When a change affects pixels, browser APIs, inputs, downloads, gestures, or recovery, add focused unit coverage and update the browser smoke or release validation evidence for the affected behavior.

## PWA and offline upgrades

`vite.config.ts` configures the service worker with automatic updates and precaches built HTML, JavaScript, CSS, SVG, PNG, and ICO files. The manifest scope and start URL are `/`. `index.html` carries the Content Security Policy, including same-origin module workers. Keep those policies compatible with the generated worker and its assets.

The app shell becomes available offline after an online visit installs the service worker and fills its cache. A page already open during a deployment can continue to show its loaded version. Test both a fresh installation and an upgrade from the previous build. Keep `index.html` and the service worker current at the host and CDN, and retain long-lived caching only for fingerprinted assets. A subpath deployment requires coordinated Vite base, asset, manifest, and service-worker scope changes.
