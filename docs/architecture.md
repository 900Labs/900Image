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

Clipped layers form a contiguous run after a raster base in bottom-to-top order. The renderer isolates the run in a base-sized canvas. Normal clips use `source-atop`. When a clipped blend needs opaque backdrop colors, the renderer temporarily sets alpha to opaque in strips and restores coverage from the base pixels and mask. Base opacity and blending apply once to the result. The Navigator scales layers and masks before compositing and skips work when hidden.

`src/lib/canvas/color-blend.ts` compares RGB totals for Lighter Color and Darker Color. Equal totals select the source. It reads transformed pixels in bounded strips, including when a mask limits the source. An external clip over a single-layer pass-through group uses the blended backdrop and preserves base coverage. The base carries `clippingPassThrough` only while the stack exists. Releasing or deleting the last clip removes that flag. Undo restores it.

## Editing and history

The editor store is the document mutation boundary. Add a store operation when a new UI action changes pixels or layer metadata. Preserve the existing sequence for undoable edits by capturing history before mutation, applying the edit, updating thumbnails or revision state where needed, and requesting a render.

History snapshots include pixel data, masks, layer metadata, active layer, and canvas dimensions. Brush and pointer gestures use a shared gesture snapshot so one stroke forms one undo step. Keep pre-capture size checks intact. Undo and redo stacks each have limits of 50 steps and 256 MiB in `src/lib/utils/limits.ts` and `editor.svelte.ts`.

The editor requests `willReadFrequently` on editable layers of at least 4,194,304 pixels (16 MiB of RGBA) because snapshots read the entire layer. A successful full replacement releases the outgoing layer and mask canvases. Undo and Redo rebuild them from saved pixels. Never release a canvas still shared with the new stack.

On manual Load or Restore, the editor can reuse an existing history entry’s pixel data for an outgoing layer or mask of at least 16 MiB. It searches the four most recent Undo entries for the same layer ID and dimensions. It compares RGBA bytes and color space in strips of at most 512 KiB, checking masks independently. A difference requires a separate snapshot. Paint layers can still share identical leading strips. Metadata stays separate, and each step counts at its full logical size toward the existing limits. These pixel buffers are read-only within history. Restoring them copies the pixels into new editable canvases.

When a project switch captures a paint layer of at least 16 MiB, an opaque first strip enables RGB storage. The editor finds the range of each color channel per opaque strip. It stores a constant once. For a range of up to 128 consecutive values it stores offsets from the minimum in one to seven bits when this saves space. Wider channels use one byte per pixel. If all three need eight bits, the editor keeps interleaved RGB. Later strips with any transparency keep all four channels, including invisible RGB. A translucent first strip keeps the whole plane in RGBA. Undo and Redo carry the same policy across the switch. Restoration expands the strips into one reusable RGBA buffer.

A mask of at least 16 MiB can use compact alpha strips in history. Every pixel with nonzero alpha must have the same RGB, either black (common in PSDs) or white (common in the editor). Fully transparent pixels must have zero RGB. The store checks every channel, keeps the color and color space, and reconstructs the exact pixels with one reusable strip. A mismatch falls back to full RGBA. The active layer of a touch gesture always keeps its full mask so cancellation can restore it directly.

Each eligible strip that contains only alpha 0 and 255 uses one bit per pixel. The first pixel occupies the low bit of the first byte. Each strip starts a new byte, including when the preceding strip ends partway through a byte. A single intermediate opacity keeps that strip at one byte per pixel. The same reader checks history candidates and restores pixels for Undo and Redo.

When Undo crosses a project switch, the editor captures the outgoing project for Redo. Once a freshly read mask strip passes validation, it can pack the alpha bytes into the front of that same buffer. A write never reaches an unread alpha byte. Where supported, `transferToFixedLength` detaches the old buffer and returns only the packed length. If the operation is unavailable or rejected, the editor uses a separate compact array. This step never detaches a paint readback, a history candidate or a partial view. A later incompatible strip triggers a full read from the unchanged canvas. Redo, ordinary edits and touch rollback keep their existing mask capture behavior.

After a successful project Undo, the editor has copied the incoming pixels to editable canvases and finished updating both stacks. It can then release compact paint from the consumed snapshot. It first removes every buffer still referenced by either stack from the set of candidates, including shared prefixes and the new Redo entry. The browser handles cleanup if transfer is unavailable or rejected. A failed restore leaves the previous snapshot available for retry.

Two distinct 4000 × 4000 binary masks use 4,000,000 bytes for the history pixel arrays. With partial opacity in every strip they use 32,000,000 bytes. The history budget counts 128,000,000 bytes in both cases. Live canvases, downloads and IndexedDB records keep their existing formats. See the [Undo measurements](release/large-image-and-psd.md#undo-memory-for-large-masks).

Undo and Redo capture the current document and prepare all replacement layers before consuming the source entry or changing the recovery identity. A failed read or allocation keeps the previous document and stacks available for another attempt. The editor releases partially restored canvases on failure and drops the consumed entry after a successful swap.

## Saving and recovery

`src/lib/utils/project.ts` serializes editable JSON. The editor tracks document replacements separately from edits. It rejects a delayed import if the user has edited the document while decoding. Starting a project download clears the unsaved indicator only for the same document and change version. Browsers cannot guarantee the download completed. Recovery and image export leave the unsaved indicator alone.

For a layer or mask PNG of at least 256 KiB of base64 text, `downloadProject` assembles the JSON Blob in 256 KiB pieces. For unescaped ASCII image data, one 256 KiB buffer serves the whole download. Each Blob copies the written bytes before the buffer is reused. If `TextEncoder.encodeInto` is missing or reads only part of a slice, the Blob gets the original string slice. This avoids creating another string the size of the whole project. Metadata and strings that require escaping still use `JSON.stringify`. The editor checks the embedded character count before assembly and the final byte size against the 80 MiB limit. It revokes the download URL even if the click fails.

### Adjustment compatibility

The renderer passes each layer's `adjustmentVersion` to `applyAdjustments`. Version 1 preserves the original arithmetic, channel rounding and filter order. Version 2 uses signed tone changes weighted by luminance and a color boost that decreases with the existing RGB range. New layers and direct pixel edits use version 2. Duplication, transforms and history preserve the layer version. Updating a legacy layer is an explicit, undoable edit.

| Project file | Read and write rules |
|---|---|
| Version 1 | No layer version fields. On import, a live layer with nonzero Highlights, Shadows or Vibrance retains the original rendering. All other layers can use the current controls without changing the saved image. |
| Version 2 | Every adjustment layer carries numeric `adjustmentVersion` 1 or 2. The writer selects this format when a corrected layer uses one of the three controls, including hidden layers, and no layer needs version 3. |
| Version 3 | Uses the version 2 adjustment fields and requires clipping or a layer with `lighter-color` or `darker-color`. Only a raster base followed by a clip may carry `clippingPassThrough`. A clipping run cannot begin the document, cross an adjustment or include an adjustment. Older readers reject this format. |

Keep the rendering version outside `adjustmentValues`. Both rendering and resource checks use the slider values to detect whether an adjustment has an effect. Downloads and IndexedDB snapshots use the same project serializer. The IndexedDB schema version is independent of the file version.

On the first project load, the editor tests whether a partially transparent PNG survives a native canvas round trip. The probe includes bright and dark values because some WebKit builds darken bright channels and some Firefox builds lighten dark ones. On affected engines with `DecompressionStream`, `src/lib/utils/project-png.ts` restores non-interlaced 8-bit RGBA layer PNGs with compatible sRGB metadata directly into `ImageData`. It validates dimensions, chunk order, checksums and the exact decompressed length before writing pixels. Where the canvas rounds up on write, the reader reconstructs the nearest premultiplied value and rounds down when converting back to straight alpha. The native reader handles other formats, unsupported profiles, masks and engines without this API.

For embedded PNG URLs of at least 4,194,304 characters, `src/lib/utils/project-native-png.ts` decodes base64 in 256 KiB chunks, carrying incomplete groups of four characters between chunks. It decodes into one buffer per PNG using `setFromBase64` or `atob`. The buffer allows an extra group for the final unpadded chunk. Each Blob copies only the bytes written. An incomplete read returns to the original data URL. When the first decoded chunk starts with a noninterlaced 8-bit RGBA header immediately followed by IDAT, the native reader tries `createImageBitmap`. It closes the bitmap immediately after drawing, even if the draw throws. Draw errors propagate.

An intervening chunk such as a color profile can change how a browser converts pixels. For those files, other headers or unavailable or failed bitmap decoding, the reader loads the Blob through an image element and revokes its object URL on success or failure. Small images, browsers without object URL support and inputs the chunk decoder cannot handle use the original data URL. This decoding step leaves the saved PNGs unchanged.

`importProject` tracks each layer and mask before drawing. It releases pending canvases if an image fails to decode. Manual Load and Restore share a final change check before saving Undo history and replacing the document. A stale result releases its own canvases and leaves the current document intact.

`App.svelte` requests a checkpoint every 30 seconds, on becoming hidden and on page exit. `RecoverySession` in `src/lib/utils/recovery.ts` serializes overlapping requests, skips unchanged documents and waits for edits to be committed before saving. A final asynchronous write can be interrupted. The browser controls whether the close warning appears.

For periodic saves, `src/lib/utils/periodic-autosave.ts` requests an exclusive Web Lock on the same origin. It checks the current document when the lock is granted and holds the lock from snapshot creation through the IndexedDB write. If the browser lacks this API, rejects the request or takes more than five seconds to grant it, the tab attempts an ordinary save. Hiding or leaving the page cancels a queued request and triggers the existing immediate checkpoint. Those fallback and lifecycle saves can overlap another tab’s work. A write failure still follows the recovery session’s retry rules.

`src/lib/utils/storage.ts` uses database `900image`, version 1, store `projects`. New copies use `autosave:<uuid>`. Restoring the legacy `autosave` key leaves it intact. On the next edit, the restored document gets a separate key.

When creating the store, the editor adds a `recoveryListing` index. Existing databases stay at version 1 so the RC2 editor and older open tabs can still access them. There is no migration. For validated session copies with at least 1,048,576 embedded PNG characters, the writer stores a tuple of listing version, timestamp, width, height and layer count on the same record as the project. IndexedDB updates the index on replacement or deletion. An older writer that omits the tuple removes the corresponding index entry.

Each tab runs one recovery listing at a time. Calls waiting to start share the next scan. Calls arriving while a scan runs wait for a fresh transaction after it completes or aborts. Each caller gets its own copy of the metadata. The tab keeps no cached listing for future requests.

The chooser reads index keys and primary keys in one transaction. For a missing or invalid listing, a legacy key or a database without the index, it reads and validates one project at a time. The listing only supplies display metadata. Restore always checks the selected record, timestamp and project data. Downloaded JSON excludes the listing.

The store compares the selected timestamp and writes or deletes within one read/write transaction. A stale selection cannot discard a newer copy. If another tab already saved changes to a restored project, the second writer forks its copy. A missing record or a timestamp mismatch returns `stale` when a revision is expected. A transaction or quota error returns `failed` and leaves the saved version and key unchanged so the next checkpoint retries it. A user can remove copies individually. Avoid automatic pruning that would erase unrelated work.

For projects with at least 1,048,576 characters across embedded layer and mask PNGs, the store queues a same-key `get` immediately after `put` in the same transaction. An unreadable value can abort the write and preserve the previous checkpoint. The editor never accesses the extra request’s result, so it avoids creating another project object in JavaScript. The browser still has to read the bytes. This threshold limits the extra work to large saves. The [Chromium measurements](release/large-image-and-psd.md#recovery-history-and-concurrent-saves) cover closing the writer immediately after saving.

## Resource admission and untrusted input

`src/lib/utils/limits.ts` is the shared source for dimensions, file sizes, layer count, aggregate decoded memory, adjustment work, batch output, and history budgets. A canvas is limited to 8,192 pixels per side and 16 million pixels. A document is limited to 40 layers and 256 MiB of decoded layer and mask data. Adjustment work is limited to 48 million canvas-pixels per effective adjustment stack. Raster files are capped at 50 MiB, PSD files at 100 MiB, loaded and saved project files at 80 MiB, and batch output at 256 MiB across at most 50 inputs.

For new allocations, validate dimensions before creating canvases and count the allocation together with the existing document. Include masks when they allocate pixel surfaces. Validate adjustment work separately. The project validator and editor store contain aggregate examples. Count every layer and mask together before admitting a project.

Raster imports check file type, size, and signature before browser decode, then check decoded dimensions. PSD parsing is loaded dynamically. The importer reads raw channel data, checks structure and cumulative layer and mask costs before conversion, then releases parser canvases as layers are copied. Project files accept embedded PNG data, validate its dimensions against project metadata, and reject external image URLs.

PSD import checks two separate 256 MiB totals. The first estimates decoded buffers at 4 bytes per pixel for 8-bit RGBA, 5 for 8-bit CMYK and 8 or 16 for 16-bit or 32-bit channels. The second counts editable RGBA canvases including each retained mask at the full size of its layer. Actual browser memory also includes temporary copies, history and the display. The importer prefers a primary raster mask with pixels and can use the separate real mask when there is no active vector mask. Where a solid vector fill already includes antialiased coverage, `psd-vector-coverage.ts` compares the combined mask against layer alpha times the user mask at every pixel. Only an exact match with a duplicated partial edge permits the reader to use the user mask alone or omit a redundant vector mask. Optional real masks must fit the remaining decode budget. A failed comparison keeps the primary mask.

The mask reader passes only the selected channel to the decoder, even when the file repeats a channel ID. The importer decodes a group mask once, intersects enabled masks in layer coordinates in strips and accounts for the retained mask on each base. Shared coverage is applied once per clipping run.

For overlapping direct Normal siblings under one 8-bit soft mask, `psd-mask.ts` works from the top down in strips. If the group mask is `g` and the unmasked upper paint transmits a fraction `t`, the masked stack transmits `1 - g + g*t`. Multiplying each lower combined mask by `t / (1 - g + g*t)` preserves its contribution. Fully black and white areas keep their masks. The correction retains the source paint and describes the initial overlap only. For nested, full-strength Normal or Pass Through groups, the importer finishes each inner group before applying its parent. It processes occupied row spans with at most 768 KiB of scratch and caps this path at 48 million pixel visits. Clipped paint, skipped active masks and unsupported styles use ordinary intersections.

Group and comparison masks use bounded deflate decoding for 8-bit ZIP channels with or without prediction. ZIP group masks at higher bit depths or without native decompression remain unsupported and trigger the approximation notice on visible groups.

`psd-gradient.ts` samples a single enabled normal, classic RGB gradient overlay on an 8-bit RGB base into a 4,097-entry ramp. Color and opacity stops interpolate separately. The importer adds the resulting pixel layer above the existing clips. Standalone zero-fill shapes keep their effect and original coverage together. Partial fill, unsupported gradients and overlays that would exceed the layer or memory limits fall back to the source with the approximation notice. The renderer approximates easing and omits dithering.

The importer reserves space for the source layers first. In 8-bit RGB files it can convert consecutive Normal adjustments on a sibling base to separate clipped paint layers. A different paint layer, unsupported transfer or group boundary ends that sequence. `psd-brightness.ts` estimates modern and legacy Brightness/Contrast. `psd-color-adjustments.ts` applies individual Curves before the master curve using natural cubic splines. Hue/Saturation weights hue offsets by range. Targeted lightness shifts the midpoint by up to half the input chroma while narrowing the channel spread around it. The strongest positive and negative changes add to chroma gain, including when a band also changes lightness or hue. Rounding the lightness-adjusted channels before applying saturation reduces color shifts near gray. Overlapping ranges remain approximate. Colorize reads its own hue, saturation and lightness fields. Invert reverses each RGB byte. `psd-exposure.ts` builds an 8-bit lookup table. It converts each channel to linear light with a 2.2 power transform, multiplies by two raised to the exposure setting, adds the offset, clamps, applies inverse gamma and converts back. Auto and Lab remain unsupported.

`psd-adjustment-stack.ts` carries the running RGB through up to three 256 KiB strips at a time. Each snapshot stores full color at nonzero coverage. Earlier visible snapshots contribute to later inputs through their own opacity and mask. The renderer applies the base coverage once. The importer projects each adjustment mask to the output bounds. It checks raw channel lengths and validates PackBits rows against the selected channel view before decoding. ZIP output must fit the declared dimensions. A damaged active mask stops the affected sequence. A disabled mask can be dropped without changing the visible adjustment.

For a document run, `psd-import.ts` renders just the preceding layers to a temporary canvas. The next paint layer and its shadows remain above the result. Visible full-strength Pass Through groups without active masks, effects or clipping boundaries can share the document backdrop. Every pixel in that backdrop must be opaque before the importer adds document-sized copies. A visible document adjustment with full opacity and no active mask can itself carry clipped adjustments. A neutral transfer normally needs no layer, except when it provides this clipping base. The temporary composite is released after rendering. The editable source layers remain in the project. Later runs reserve scratch space for earlier document-sized paint and masks.

A top-level Normal group with one plain raster base can instead use a single unmasked adjustment as clipped paint. This preserves the local alpha even on transparent documents. Following raster clips become visible according to their source flags only if the adjustment fits the remaining budget.

For more complex nested groups, `psd-group-plan.ts` checks the whole visible subtree of a top-level Normal or Screen group before reserving one document-sized layer. It requires two or more paint layers and a supported adjustment. A sibling clip, an unsupported blend, a paint mask already combined with a group mask or an over-budget render prevents this conversion. A failed adjustment mask decode keeps the source layers visible.

`psd-group-composite.ts` renders in strips of up to 65,536 pixels. Normal and Screen subgroups start on transparency. A masked Pass Through subgroup starts with its parent’s local backdrop, then mixes the old and new premultiplied pixels by mask coverage. Adjustments change straight RGB while preserving alpha. The outer blend runs once in the editor. On success the importer hides the original raster layers and adds the visible **/ Composite** copy above them. This path reserves scratch for each nesting level, counts decoded masks and caps estimated work at 48 million pixel visits per group.

`psd-effects.ts` renders supported drop shadows and solid outside strokes behind their source. It uses the masked silhouette, expands the bounds and approximates soft shadows with three box blur passes. Centered strokes sit above the source. They use the difference between expanded and eroded coverage at half the specified width. Inside strokes use the difference between the silhouette and its erosion at the full stroke width. On eligible Normal raster bases, clipping applies coverage once. When a mixed style or blend mode needs independent inside paint over a visible raster fill, the importer skips partially covered edge pixels. For an isolated gradient shape with a matching closed vector outline, the path can supply the contour while the raster keeps the gradient. At reduced layer opacity the importer skips inside and centered strokes unless the stroke is the only visible style on a zero-fill base. This avoids applying opacity twice.

For a clipped pair of solid strokes, the importer verifies an immediately preceding top-level raster base with ordinary transparency and default blend ranges. It reserves both styles together. The outside stroke goes directly below the clipped source and the inside stroke directly above it, before any later clips. Both share the original base. The importer uses stored pixel widths at unit scale or when a baked vector stroke’s resolution accounts for the style scale.

The importer counts layer slots, full-size retained masks, snapshots and peak temporary buffers. The cumulative limit of 144 million estimated pixel visits covers stroke and shadow work, adjustment transfers, active hue ranges, mask decoding, nested coverage, mixing and document snapshots. Original layers take precedence when optional paint would exceed a limit. Generated pixels reflect the initial masks and visibility. Subsequent edits do not regenerate them.

`psd-text-backdrop.ts` requires a flat, opaque backing and rejects overlapping paint or strokes before reading a genuine three-channel 8-bit RGB composite. `psd-text.ts` requires the entire rectangle to match its blending model. Only then can it adjust partially transparent text edges while preserving the original color. A soft shadow can overlap only if the combined upper bound on the shadow contribution is at most one alpha level. The bound uses the same blur passes as the renderer. Missing evidence or insufficient memory leaves the original raster in use.

Raster channels take precedence. Without them, `src/lib/utils/psd-vector.ts` can plan one closed RGB fill with at most 256 knots per shape. It bounds control points to a document-sized drawing surface and charges that surface to both admission checks before drawing. Vector path strokes, compound paths and inverted paths remain unsupported. A sole vector layer with confirmed merged data keeps its source antialiasing. If there are no usable layers, the importer checks the decoded size before reading the embedded composite. The 8-bit path uses the original transparency flag to remove the white matte. The [project comparison](release/project-compatibility.md) checks initial appearance and persistence independently.

The layer stack is flat. Each imported leaf carries its ancestor names and visibility. A clipping base carries shared group opacity. A group can supply a clipping base if its children reduce to one unambiguous stack. Unsupported nested clipping and missing bases leave affected layers hidden and editable. See the [user guide](user-guide.md) for differences from isolated group compositing.

## Outputs and background work

Single-image export, batch processing, and PSD or project loading live in `src/lib/utils/`. Single and batch raster outputs share `src/lib/utils/canvas-encoder.ts`. Keep its MIME and signature verification before assigning a download extension. Browsers can silently substitute PNG for WebP. The UI probes encoder support and disables WebP when the browser cannot produce valid WebP data.

The renderer releases temporary mask and adjustment canvases after drawing. Single-image export releases temporary composites and resized canvases once their consumers finish, including on encoding errors. A full-size document export can encode the source canvas directly for a single visible sRGB raster covering the document at the origin with normal blending and full opacity. Masks, clipping, adjustments and document resizes use the compositor. Resampling a source layer directly can change translucent pixels in WebKit. Export never releases an editor-owned canvas.

Blur and sharpen use `src/lib/filters/filter-worker.ts` at 262,144 pixels or more. The worker transfers the pixel buffer. The editor checks whether the active document state still matches before applying the returned pixels. Preserve the synchronous path for small images and the fallback when the worker cannot start. The [large-image and PSD checks](release/large-image-and-psd.md) verify a completed transfer and compare decoded output across both paths.

## Keyboard access and language

`src/App.svelte` manages modal focus and blocks editor shortcuts during text composition, field editing and modal interaction. Dialogs pass their trigger explicitly for browsers that leave clicked buttons unfocused. A control that disappears or becomes unavailable hands off keyboard focus to a related action. The startup recovery choice stays explicit.

`src/lib/utils/i18n.svelte.ts` validates the stored language against the seven catalogs and updates the document title, language, direction and diagnostics. The local storage keys `900image.locale` and `900image.toolShortcuts` are optional. A fresh profile uses English and enables single-letter tools. The settings survive reloads independently of IndexedDB recovery and the service worker cache.

## Tests and CI

Vitest uses jsdom and canvas mocks for fast unit and component tests. Tests under `src/lib/__tests__/` cover limits, project validation, history, rendering, gestures, filters, exports, and diagnostics. Canvas mocks cannot establish browser rendering or decoder behavior.

Run `npm run build` and `npm run fixtures:release` before the production browser checks. `npm run test:browser -- chromium firefox webkit` checks layout and imports, samples output pixels, exercises masks and history, waits for IndexedDB recovery, then verifies offline reload. The same script supports `chrome` and `msedge` channels.

`npm run test:accessibility -- chromium` checks keyboard focus, modal navigation, layer order, mask controls and recovery. `npm run test:languages -- chromium` checks all seven languages on wide and narrow layouts, then stops the server and checks offline reloads. See the [desktop validation record](release/desktop-accessibility-languages.md) for manual checks and limitations.

`npm run test:history -- chromium` checks eleven edits through the desktop UI. It captures the project Blob at the download link and compares project metadata and decoded layer pixels before and after each Undo and Redo. Only the save timestamp is excluded. `npm run test:recovery -- chromium` checks actual downloads against a restored copy after the next checkpoint, even when **Save** has cleared the unsaved indicator. A version 1 fixture also checks the exact embedded PNGs of a 1152 × 1152 layer and mask after Load and Restore. A separate check paints a restored mask and verifies the saved layer and mask through Undo and Redo.

`npm run test:chooser -- --check-reads --history --profile-save --profile-switch --expect-bitmaps --paint` compares five project downloads after three restores, Undo and Redo. Its 2048 × 2048 masks reach the storage threshold and include partial opacity. The [older database check](release/large-image-and-psd.md#recovery-lists-and-project-switches-on-25-december-2026) repeats five clicks in the same task and places a translucent pixel at the end of each paint layer. The test temporarily wraps PNG encoding and object URL creation in the reader tab. Chromium timestamps the calls and Playwright waits for the file. Only a dedicated Linux run with `--memory` measures container memory.

The [switch profile](release/large-image-and-psd.md#peak-memory-during-the-third-restore) checks the sequence of paint, mask and history reads without forcing collection. Both runs with `--expect-bitmaps` require the layer and mask bitmaps to close during the third Restore. A separate `--history --binary-mask` run checks seven downloads through two Undo and two Redo steps. Another run uses `--direct` for one immediate click in the page on an older database. It checks the same read counts as the five-click run. The fifth and sixth runs use `--vary-rgb` for 32 blue values and `--wide-rgb` for the full range in each channel. All six runs verify queued viewport draws. See the [full-size measurements](release/large-image-and-psd.md#undo-and-the-following-save) for the 4000 × 4000 comparison.

The small PSD browser checks run the advanced cases in a fresh profile by default. `npm run test:psd -- --single-session chromium` keeps the earlier imports and downloads in the same profile. Both paths use the real Export dialog and compare the resulting PNG pixels.

`npm run test:coverage` measures TypeScript under `src/lib/`, excluding tests, components and declarations. The report goes to `coverage/`. Browser scripts run separately. See the [RC2 matrix](release/0.9.0-rc.2-validation-matrix.md) for the recovery, layered export, print, input and offline upgrade commands.

CI in `.github/workflows/ci.yml` pins [checkout v7.0.1](https://github.com/actions/checkout/releases/tag/v7.0.1) and [setup-node v7.2.0](https://github.com/actions/setup-node/releases/tag/v7.2.0) by commit. The actions run on Node 24 with automatic package manager caching disabled. The project installs the locked dependencies on Node 22, then runs Svelte diagnostics, Vitest, production build, and the browser smoke matrix. When a change affects pixels, browser APIs, inputs, downloads, gestures, or recovery, add focused unit coverage and update the browser smoke or release validation evidence for the affected behavior.

## PWA and offline upgrades

`vite.config.ts` configures the service worker with automatic updates and precaches built HTML, JavaScript, CSS, SVG, PNG, and ICO files. The manifest scope and start URL are `/`. `index.html` carries the Content Security Policy, including same-origin module workers. Keep those policies compatible with the generated worker and its assets.

The app shell becomes available offline after an online visit installs the service worker and fills its cache. A page already open during a deployment can continue to show its loaded version. Test both a fresh installation and an upgrade from the previous build. Keep `index.html` and the service worker current at the host and CDN, and retain long-lived caching only for fingerprinted assets. A subpath deployment requires coordinated Vite base, asset, manifest, and service-worker scope changes.
