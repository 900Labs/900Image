# Release Checklist

Use this checklist before tagging a release. [RC3 validation](docs/release/0.9.0-rc.3-validation-matrix.md) tracks current evidence. Stable promotion remains blocked pending physical iOS Safari and Android Chrome testing and the remaining manual checks.

## Required Local Checks

```bash
npm ci --strict-peer-deps --engine-strict
npm run check
npm run test:coverage
npm run build
npm run fixtures:release
npx playwright install chromium firefox webkit
npm run test:browser -- chromium firefox webkit
npm run test:layers -- chromium firefox webkit
npm run test:psd -- chromium firefox webkit
npm run test:large-image -- --size=smoke --sessions
npm run test:large-image -- --size=smoke --concurrent
node --test scripts/memory-telemetry.test.mjs
npm run test:chooser -- --check-reads --history --profile-save --profile-switch --expect-bitmaps --paint
npm run test:chooser -- --check-reads --existing --history --late-alpha --repeat --profile-switch --expect-bitmaps --paint
npm run test:chooser -- --check-reads --history --binary-mask --paint
npm run test:chooser -- --check-reads --existing --history --late-alpha --direct --paint
npm run test:chooser -- --check-reads --existing --history --late-alpha --direct --paint --vary-rgb
npm run test:chooser -- --check-reads --existing --history --late-alpha --direct --paint --wide-rgb
npm run test:chooser -- --check-reads --existing --history --late-alpha --direct --paint --noise-rgb --retry-redo
npm run test:chooser -- --check-reads --existing --history --late-alpha --direct --paint --expect-save-worker --hold-save
npm run test:chooser -- --check-reads --existing --history --late-alpha --repeat --paint --expect-save-worker --no-list-worker --no-restore-worker
npm run test:chooser -- --check-reads --existing --history --late-alpha --repeat --paint --no-workers --expect-page-save
npm run test:chooser -- --check-reads --existing --history --late-alpha --direct --paint --no-save-worker --expect-page-save
npm run test:adjustments -- chromium firefox webkit
npm run test:history -- chromium firefox webkit
npm run test:accessibility -- chromium firefox webkit
npm run test:languages -- chromium firefox webkit
npm run test:recovery -- chromium firefox webkit
npm run test:input -- chromium
npm run test:upgrade -- chromium
npm run test:installed -- chromium
```

Use `npm run test:browser -- msedge` with an installed Microsoft Edge. Use `chrome` for installed Google Chrome.

Repeat the [desktop and language checks](docs/release/desktop-accessibility-languages.md) for the candidate. Record native picker results, actual screen-reader use and independent language review separately from automation.

Repeat the [real-project comparisons](docs/release/project-compatibility.md) and [upgrade from the installed RC2 app](docs/release/project-compatibility.md#upgrade-from-the-shipped-rc2-app). Record import fidelity separately from save and reload results. Check that the old build still opens offline after an interrupted update and that the retry preserves the recovery copies.

Repeat the [interrupted edits and Display P3 checks](docs/release/project-compatibility.md#interrupted-editing-and-color-profiles). Verify the earlier edit after rollback and the new mask after retry. Compare converted pixels with the same browser’s reference with and without workers.

Repeat the [two-tab and storage checks](docs/release/project-compatibility.md#two-tabs-and-storage-limits). After a failed save, verify that each tab’s edits reopen from its own copy. Require a real quota refusal and successful retry in Chromium.

Run the [canvas loss and stalled Save tests](docs/release/project-compatibility.md#canvas-loss-and-stalled-save). Check that a rejected switch preserves Undo and Redo and a failed bitmap capture releases late arrivals.

Check a version 3 project with translucent clipping and a separate raster mask. Verify Save, Load, undo, recovery, export and safe rejection in the published RC2 editor. Repeat with Lighter Color and Darker Color alone, including hidden layers. Expect version 3. Remove all clips and switch back to Normal. Confirm the editor chooses version 1 or 2 according to the adjustment settings.

For changes to PSD loading, filtering, rendering or memory limits, use the [full-size reliability checks](docs/release/large-image-and-psd.md) to compare the worker and fallback, verify recovery and check layered exports. Repeat 16 MP JPEG recovery in both modes at 1536 MiB. Repeat with `--sessions` to alternate between two large recovery copies four times in the same page, then check Undo and Redo. Run `--concurrent` separately to verify that both projects survive when their timers are due together. Use a fresh container per attempt. Run with and without `--memory` and record the browser, sampled phase peaks, total peak memory, out-of-memory kills and every failure alongside the passes.

For recovery or project download changes, run the [three-project comparison](docs/release/large-image-and-psd.md#three-masked-recovery-projects-on-14-december-2026) with and without the index. Check temporary and disk-backed profiles. Record failed attempts and count any kernel memory kill as a failure even if every download matched.

Check [large mask history](docs/release/large-image-and-psd.md#undo-memory-for-large-masks) with `--history --binary-mask`. Verify three distinct restored downloads and four more after Undo twice and Redo twice. Keep the final partially transparent pixel on the third generated mask. If decode or history capture fails, the current document and Redo must remain usable.

Check [recovery lists and project switches](docs/release/large-image-and-psd.md#recovery-lists-and-project-switches-on-25-december-2026) with `npm run test:chooser -- --full --history --heap` with and without `--existing`. Keep forced collection separate from peak measurements. With `--existing --repeat`, five immediate clicks should read each of the three older copies once. For the three large records, require three consecutive metadata replies with each worker terminated before the next starts. The page reads keys only. For a successful worker Restore, require one selection, two bitmap transfers on the masked fixture and no page reads. With both recovery workers blocked or the Worker API removed, require three page reads for each older list and one for the selection. Repeat the [16 MP comparison](docs/release/large-image-and-psd.md#older-recovery-lists-and-save-without-workers). Check two sequential PNG conversions per Save with `--expect-page-save` for both a missing API and a blocked Save worker. Repeat with `--existing --history --paint --late-alpha --direct` for a single immediate click, then with neither click flag. Verify Undo and Redo and record every kernel kill even if all files match.

With workers unavailable, repeat the [third Restore through Undo](docs/release/large-image-and-psd.md#saving-a-masked-project-before-undo-without-workers) five times at 1536 MiB. Keep the two original readings with `--save-retention`. Add `--trace-retention` in a separate run. Record failures by phase, distinguish missing downloads from kernel kills and check how many sessions reached the limit. Verify all five files, including those after Undo and Redo.

For [Save through Undo](docs/release/large-image-and-psd.md#undo-and-the-following-save), repeat `npm run test:chooser -- --full --memory --existing --paint --history --direct --late-alpha` on the original fixture, then with `--vary-rgb` and separately with `--wide-rgb`. For each run take the maximum of `save-3`, `verify-3` and `Undo`. Report incomplete attempts separately. Check the subsequent Save, Redo and final download for displaced peaks. Replace `--memory` with `--heap` for the separate retained storage check. Run `--noise-rgb` separately for [nonrepeating RGB](docs/release/large-image-and-psd.md#redo-memory-and-undo-speed). With `--full`, this control uses 3600 × 3600 pixels to fit the 80 MiB file limit. Compare it only with the same input. Keep `--retry-redo` separate from any profiling. For [Save through Redo](docs/release/large-image-and-psd.md#mask-reconstruction-after-save), compare the complete interval through the final Save. Test a refused mask, an interrupted paint upload and a reported lost context. Verify the alert, both history controls and a matching download after each failure. Require the final retry to succeed.

For [Save after Undo](docs/release/large-image-and-psd.md#save-after-undo-in-a-worker), repeat both the sampled and unsampled sessions at 1536 MiB. Check the kernel kill counter even after a matching download. Run the separate retention probe with both profile types. Hold the fourth Save open and try the toolbar and keyboard history commands. Confirm that the original file downloads once and Redo works again when Save finishes.

Use `npm run test:chooser -- --full --profile-switch --check-reads --expect-bitmaps` with and without `--existing` for the [third Restore](docs/release/large-image-and-psd.md#peak-memory-during-the-third-restore). Check both bitmap closes on eligible Chromium fixtures. Compare the [third Restore and first Undo](docs/release/large-image-and-psd.md#third-restore-and-first-undo-in-recovery-workers) with the previous build using fresh containers and both sampled and unsampled bursts. Compare translucent paint and mask colors with the original loader for plain and color-profiled PNGs.

Run `npm run test:chooser -- --full --history --memory` separately. Repeat with `--paint` to check queued viewport draws. Verify all five project downloads after three restores, Undo and Redo. Paint a restored mask, save it and check that Undo and Redo preserve the layer pixels and restore the expected mask.

To investigate a Save peak, repeat `npm run test:chooser -- --full --memory --profile-save` with and without `--existing`. Record missing or dropped samples and keep those results separate from the [ordinary Save measurements](docs/release/large-image-and-psd.md#save-memory-on-25-december-2026). For a PSD export timeout, keep the fixture and stage from the first failure and repeat `npm run test:psd -- --single-session chromium` to check the continuous sequence.

For RC3, also run the [upgrade from the published RC1 source](docs/release/0.9.0-rc.2-validation-matrix.md#reproduce-the-rc1-upgrade) in a browser tab and an installed window. Check that offline recovery and reopening preserve the original adjustment pixels before opting into version 2.

When sharing dependency metadata with the npm registry is appropriate, run both `npm audit --omit=dev` and `npm audit`. Record outstanding findings, including development tools. Review the compatibility of any proposed fixes.

Workbox 7.4.1 requests an older version of `glob` for selecting files to cache. The override in `package.json` applies only to that Workbox version. When updating Workbox, run `npm ls workbox-build glob minimatch` and repeat both audits. Remove the override once Workbox resolves patched versions on its own. Verify the precache contents, installed offline launch and interrupted upgrade after any change.

## Manual Browser Checks

- Open the production build with `npm run preview`.
- Load PNG, JPEG, WebP, and PSD files within documented limits.
- Compare [layered PSD imports](docs/release/project-compatibility.md#what-the-public-files-showed) against source exports before editing. Check text edges, overlapping children under two soft masks, shadow offsets and all three stroke positions.
- Verify stacked Curves, Hue/Saturation, Colorize, Invert and Exposure with nonzero gain and offset and a non-default gamma. Check source colors, mask coverage and composite alpha separately. Verify that a pass-through adjustment leaves later foreground paint untouched and that a clipped group preserves transparency.
- Import an isolated Screen group and a masked Pass Through subgroup. Check the original paint and mask visibility, local alpha and foreground order. Hide **/ Composite** and show each original layer in turn.
- Confirm a clipped pair of solid strokes surrounds its source, stays inside the clipping base and sits below later clips. With only one spare layer slot, both strokes should be omitted.
- Toggle the imported copies, save, reopen and compare the export again. Check independent inside strokes on translucent edges and confirm the approximation notice on unsupported combinations.
- Confirm oversized images, PSDs, project files, exports, and batches show user-facing errors.
- Confirm a project file containing an external layer URL is rejected before any network request is made.
- Verify undo/redo for brush, eraser, move, shape, crop, resize, rotate, layer settings, filters, and adjustments.
- Verify save/load preserves layers, masks, and adjustment-layer metadata.
- Compare a saved version 1 adjustment project before and after reopening. Update one layer, undo, redo, save and recover the mixed version 2 project. Check that the older editor rejects version 2 without replacing its open document.
- Edit two projects in separate tabs and reopen both. Restore a shared copy in two tabs, edit both and verify that the second writer can keep editing its own copy. Discard one recovery copy and check that the other survives. Check the warning before leaving or replacing unsaved work.
- Download an edited project and reopen it with **Load**. After the next 30-second recovery checkpoint, reload and **Restore** the latest copy. Compare layers, masks and adjustment values with the download. Check that the [large masked project](docs/release/large-image-and-psd.md) preserves both embedded PNGs on Load and Restore.
- In an existing installation, verify that an upgrade preserves earlier recovery copies. Try a network interruption, a retry and an offline restart.
- Check PNG, JPEG, WebP and print. Verify that unsupported WebP export is disabled and no mislabeled file downloads.
- On the target host, install the app, close all browser windows and disconnect. Launch through the OS shortcut, open a layered PSD, edit, export and save. Wait for a recovery copy, restart offline and check both Restore and Load.
- Verify the production deployment serves the documented CSP header, or at minimum preserves the CSP meta tag from `index.html`.
- Smoke test current Chrome, Firefox, Safari, and Edge.
- Smoke test iOS Safari and Android Chrome with touch drawing and pinch zoom.

## Distribution checks

- Confirm the tag points to the reviewed commit. Package the production `dist/` directory and include its SHA-256 checksum as a separate download.
- Check the extracted ZIP on a local server. Confirm the editor launches offline, opens a project and saves a copy that can be reopened.
- Compare the published ZIP and checksum with the tested files. Mark RC3 as a prerelease and link the [validation record](docs/release/0.9.0-rc.3-validation-matrix.md) in the release notes.

## Release Criteria

- No known Critical or High findings remain open.
- Documentation reflects current commands, limits, and privacy behavior.
- `SECURITY.md`, `SUPPORT.md`, `CONTRIBUTING.md`, issue templates, and PR template are present.
- PWA manifest references only files that exist in `public/`.
- No telemetry, analytics, or external runtime calls are introduced.
- License remains GPL-3.0-or-later.
