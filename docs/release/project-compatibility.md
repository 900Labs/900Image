# Real projects and installed upgrades

These checks cover the development build after RC2 on 12 December 2026. **Keep the original PSD.** Of the nine original 8-bit PSDs with usable references, four matched exactly, four were within five levels per channel and one differed by up to 17 levels. One file lacks a reliable reference. The two 32-bit files had separate checks. All fourteen inputs, including two JPEGs, preserved the imported result through editing, saving and reopening in Chromium and WebKit.

## What changed

- The editor imports simple closed RGB shapes as pixel layers when their color channels are absent. A lone shape with a confirmed merged image keeps its saved antialiasing. Files with no usable layers fall back to the merged image. An 8-bit transparency test checks for a white fringe.
- [Live clipping](../user-guide.md#clipping-layers) preserves the base layer's coverage. Lighter Color and Darker Color compare whole pixels. Save and recovery use version 3 when a project contains clipping or either of these blend modes, including hidden layers. The published RC2 editor cannot read version 3.
- The editor draws supported linear and reflected gradient overlays as pixels. Active group masks combine with child masks on each base. The resulting mask is editable. Separate group controls and gradient stops are unavailable.
- Supported Brightness/Contrast, Curves, Hue/Saturation, Colorize, Invert and offset-only Exposure settings become pixel layers. An adjustment can share a clipping base or affect the opaque artwork below it, including in simple Pass Through groups. Editing a lower layer does not regenerate the copies.
- Simple drop shadows and outside strokes sit behind the source. Inside and centered strokes sit above it. A combination of styles can still change translucent edges.
- Text edge correction requires a flat background and a verified match to the saved composite across the entire text rectangle. Overlapping paint blocks correction. Faint shadow tails are allowed only within a combined bound of one alpha level. The importer keeps the original text pixels when those checks fail.
- When editable pixels exist, the editor keeps them. A notice in all seven languages advises comparing the result with the original if the importer detects features such as clipping, vector fills, active effects or group masks. Detection is incomplete. A notice can also appear when a particular file happens to match.
- For artwork that must look exactly like the source, compare the export with a PNG from the authoring application. Use that PNG if you can work with a single layer. Retain the source for future edits.

## What the public files showed

Each run opened a new browser context, imported the source, exported PNG, saved JSON, created a blank canvas and loaded the JSON. It then added a layer, painted a contrasting mark and repeated the export and project comparison. Both round trips required identical decoded pixels, layer order, masks, metadata and active layer, excluding the save time. All 28 browser and input combinations passed both round trips. The following comparisons test the separate question of whether the initial import matches the source.

| Input | Layers imported | Initial result |
| --- | ---: | --- |
| Landscape 6 and Portrait 5 JPEGs | 1 each | Matched browser decoding at 1800 × 1200 and 1200 × 1800 including EXIF orientation. |
| `0layers.psd`, `group.psd`, `hidden-groups.psd`, `mask-index.psd` | 1, 2, 3, 1 | Exact matches to the saved composites. |
| Nine-layer design | 9 | At most one level per 8-bit channel differed. Chromium changed 1,505 pixels and WebKit changed 1,546 of 540,000. |
| Eighteen-layer design | 19 | A separate gradient layer reduced the maximum channel difference from 170 to five. Of 540,000 pixels, 12,234 differed in Chromium and 12,253 in WebKit. The gradient approximation omits dithering. |
| `masks.psd` | 23 | Checking the heading near a faint shadow reduced the maximum difference from 30 to 17. Chromium differed at 37,729 pixels and WebKit at 71,527. Both went from 2,223 pixels outside two levels to 1,070. |
| `masks2.psd` | 3 | The maximum difference around rasterized text fell from 40 to four. Chromium still differed at 4,726 pixels and WebKit at 5,267. |
| `clipping-mask2.psd` | 10 | The clipped adjustment and corrected vector coverage reduced the maximum difference from 44 to two in Chromium and one in WebKit. Chromium differed at 80,310 pixels and WebKit at 84,007. Both went from 8,205 pixels outside two levels to zero. |
| `blend-and-clipping.psd` | 13 | Recovered eight solid shapes. The file sets `hasRealMergedData` to false. Its all-white placeholder previously counted as a mismatch. A source export is needed to verify the result. |
| `transparentbg.psd` | 1 merged | All 15,000 alpha values and the RGB values of 2,460 fully opaque pixels matched the raw 32-bit reference in both browsers. |
| `300dpi.psd` | 3 | Previously a blank background with 4,220 incorrect pixels. Both solid shapes now import separately and all 15,000 pixels match the saved image in both browsers. |

The tests used the [EXIF orientation examples](https://github.com/recurser/exif-orientation-examples/tree/219294e144531b0c01247913cb58b6f5531b5081), the [nine-layer design](https://github.com/meltingice/psd.js/blob/35c8ba457f3d046012936efd3777e3e3d61097b9/test/fixtures/example.psd), the [eighteen-layer design](https://github.com/meltingice/psd.js/blob/35c8ba457f3d046012936efd3777e3e3d61097b9/examples/images/example.psd) and [psd-tools samples](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files). File bytes matched the Git blobs at these revisions. Third-party files stay outside this repository and CI.

For the ten 8-bit PSDs, Pillow 12.3.0 read the merged pixels into PNGs. The rerun excluded the explicitly invalid white placeholder. Counts include pixels differing by just one level in a single channel. For the two 32-bit files we compared the uncompressed big-endian float planes directly, using linear alpha and a 1/2.2 power transform for opaque RGB. Partially transparent RGB in those two files and color-managed appearance in other applications remain unverified. A saved composite can itself be stale.

### Additional effects and text comparisons

We checked additional files from the same psd-tools revision in both browsers. These are initial import comparisons against the saved image, separate from the 28 editing checks.

- `drop-shadow-stroke-outer.psd` and `mask-fill-canvas-edge-shadow-45.psd` matched exactly, down from 1,200 and 14,308 differing pixels respectively. `text.psd` remained exact.
- In `drop-shadow-opacity.psd` the maximum difference fell from 172 to seven in Chromium and six in WebKit. In `drop-shadow-stroke-effect.psd` 304 of 40,000 pixels still differed, but the maximum difference fell from 196 to 37.
- `outside-stroke.psd` still has 16 alpha differences at corners. The largest alpha difference fell from 195 to 50. We checked alpha separately because transparent pixels in the saved composite use a white matte. In `group-clips-child-stroke.psd`, 40 of 3,072 pixels now differ, down from 284. The maximum difference fell from 255 to 50.
- We also checked `center-stroke-sizes.psd` with widths of 1, 2, 3, 5 and 7 pixels. Alpha mismatches fell from 800 to 48 in both browsers. Comparing the export over white and checking alpha separately left 48 of 9,216 pixels different, by at most 28 levels. The same widths in `inset-stroke-sizes.psd` went from 800 different pixels to an exact match in both browsers.
- In `stroke-effects.psd`, alpha differences fell from 6,615 to 6,396 in Chromium and from 6,614 to 6,395 in WebKit. Mixed styles remain visibly different. In `double-stroke-effects.psd`, 200 of 1,024 pixels still differ. The editor skips independent inside paint on translucent raster edges where a second draw would raise opacity.
- `masks3.psd` has a group mask over a single child. Both browsers matched within one level across all 1,024 pixels. The next test checks overlapping children.

### Overlapping masks and clipped color adjustments

The [nested composition](https://github.com/psd-tools/psd-tools/blob/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/adjustments/adjustment_nested_composition_1.psd) contains three overlapping raster layers under a soft mask. Its [reference PNG](https://github.com/psd-tools/psd-tools/blob/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/adjustments/adjustment_nested_composition_1.png) matched the embedded composite. The full file also uses nested blending and unsupported adjustments. Its maximum difference stayed at 164.

To isolate the mask, we copied just those three raster layers, their offsets and the group mask into a separate test over white. We independently composited their pixels in floating point, applied the group mask once and blended the result over white. Of 40,000 pixels, 338 previously differed by more than two levels. Both browsers reduced that count to zero. The maximum difference went from 89 to one in Chromium and two in WebKit. The lower masks reflect the initial overlap and can need editing if layers move.

We also tested direct clips built from the source pixels and settings of two files in the same [adjustments collection](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/adjustments). We compared the first 168 rows of each selected region with the corresponding saved pixels. The separate table below covers complete files.

- All four 50-pixel-wide regions of `curves_rgb.psd` stayed within one level across 33,600 pixels. Both browsers differed at 870 pixels.
- The leftmost 50-pixel-wide region of `huesaturation_rgb.psd` uses saturation +100. Rounding the lightness adjustment before applying saturation reduced the mean absolute RGB error from 1.26 to 0.092 levels per channel. The largest near-gray error fell from 63 to two. Both browsers reduced the number of pixels outside two levels from 3,060 of 8,400 to zero.

### Complete adjustment stacks

For these 200 × 200 PSDs we compared each browser export with the saved composite. These comparisons measure initial rendering. They are separate from the 28 editing checks above. The previous column uses the same inputs on the [development build after PR #27](https://github.com/900Labs/900Image/commit/8fc078c561ffdb4a8b6cfee09e5052e51a6618d0).

| File | Layers imported | Previous maximum channel difference | Current maximum in both browsers |
| --- | ---: | ---: | ---: |
| `adjustment_clipping.psd` | 7 | 0 | 0 |
| `curves_rgb.psd` | 9 | 9 | 9 |
| `huesaturation_rgb.psd` | 9 | 121 | 116 |
| `huesaturation_lightness_rgb.psd` | 9 | 103 | 103 |
| `huesaturation_saturation_rgb.psd` | 9 | 59 | 22 |
| `huesaturation_colorize_rgb.psd` | 9 | 255 | 2 |

The seven-layer example combines three clipped curves, an adjustment over the document and a final curve clipped to that adjustment. All 40,000 pixels matched in both browsers. In the complete `curves_rgb.psd`, 24 pixels in Chromium and 29 in WebKit differed by more than two levels. All six examples preserved every alpha value.

For Colorize, 39,996 pixels were previously more than two levels off. Both browsers reduced that count to zero. On the saturation-only file it fell from 7,347 to 4,097 in Chromium and 4,100 in WebKit. Overlapping hue and lightness ranges remain approximate.

### Nested and isolated adjustments

We compared the five `adjustment_nested_composition` PSDs with their companion PNGs from the same revision. The table shows the largest absolute difference in any channel. Both browsers preserved every alpha value.

| File number | Layers imported | Previous maximum | Chromium | WebKit |
| --- | ---: | ---: | ---: | ---: |
| 1 | 11 | 164 | 164 | 164 |
| 2 | 5 | 106 | 4 | 4 |
| 3 | 8 | 91 | 4 | 4 |
| 4 | 8 | 167 | 0 | 22 |
| 5 | 5 | 253 | 253 | 253 |

In file 4 all 1,024 pixels matched in Chromium. WebKit differed at four pixels, two by a single level. Files 1 and 5 still have large differences. File 1 includes groups using Divide and Hard Mix. File 5 uses nested Normal groups inside a Screen group. The editor cannot preserve those blending boundaries.

Two isolated Normal groups import a base, an adjustment and a clipped black layer. The saved composites contain RGB over white. We checked alpha separately on all 64,000 pixels and compared the 28,800 visible pixels over white. In both browsers `adjustment_clip_normal.psd` matched exactly and `adjustment_clip_huesaturation.psd` differed by at most one level. Both retained every alpha value.

### Editing and reopening all 28 files

We repeated both save and reload steps in Chromium and WebKit with 14 more files. These were the six complete adjustment stacks, the centered and inside stroke size tests, `stroke-effects.psd`, nested compositions 2 through 4 and the two isolated groups. All 28 additional cases preserved layers, masks, the active layer and rendered pixels before and after a visible brush edit. Together with the original 28 cases, all 56 preserved edits. This check compares each project with its own import. It can pass even when the initial import differs from the reference.

## Clipping and older readers

The browser suite generates fixtures for nested group masks, gradient overlays, Lighter Color, Darker Color, masked siblings, offsets, hidden and missing bases, vector fills, translucent clipping and Multiply. It also checks overlapping children under two soft masks, masked and consecutive clips, document adjustments over opaque and translucent paint, and a foreground above a Pass Through adjustment. Other cases exercise isolated groups, offset-only Exposure, Colorize, inside and centered strokes, shadows, and both matching and stale text composites. Translucent color checks for Curves and Hue/Saturation require exact overlay colors, exact composite alpha and at most one premultiplied channel step. The suite checks editable masks, exported pixels, project reload, releasing the last clip by keyboard and Undo. Run `npm run test:psd -- chromium firefox webkit` after building.

The translucent fixture exposed progressive color shifts. With alpha fixed at 128, six native PNG reloads reduced red from 199 to 187 in Linux WebKit. A separate Firefox check found that a dark channel rose from 1 to 7 over three reloads. The browser test now includes bright and dark channels and requires byte-identical layer PNGs across three consecutive save and reload cycles.

An additional local check used a 257 × 256 test image covering all 256 alpha levels. The saved layer PNG stayed byte-identical across three cycles in each of Linux Chromium, Firefox and WebKit. A [runtime check](../architecture.md) selects direct pixel restoration for supported RGBA PNGs on affected engines. Other PNG formats and engines without native decompression keep browser decoding.

The following comparisons used eleven additional [psd-tools files](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files). These are separate from the fourteen inputs above. The comparisons include alpha and ignore hidden RGB at fully transparent pixels.

- Six [clipping-alpha fixtures](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/clipping-alpha) have companion PNGs. Both browsers matched every alpha value. The opaque control and `ordinary_passthrough.psd` matched exactly. The other four differed by at most four RGB levels at partial alpha.
- `clipping-mask3.psd` matched exactly. `clipping-mask.psd` and `transparency/clip-opacity.psd` stayed within two channel levels. For `clipping-mask5.psd` the saved RGB includes a white matte. Compositing over white matched exactly in Chromium. WebKit differed by one level at eight RGB pixels and had five alpha differences.
- `clipping-mask4.psd` uses Lighter Color over a group with Exclusion. Preserving the pass-through backdrop reduced 121 differing pixels to zero. All 1,024 rendered pixels matched in both browsers.

In Chromium and WebKit, a masked translucent stack and a separate pass-through stack with Lighter Color both saved as version 3. Advancing the browser clock by 30 seconds, waiting for the IndexedDB write, reloading and choosing **Restore** recovered each project except for its save time. Loading either file in the verified RC2 distribution produced an unsupported-version message. Saving the existing document again confirmed that its layers and active ID were unchanged.

## Repeat a project check

After a production build, use a local file and optionally an independent reference PNG. Supply the paths through environment variables. The command below uses the repository fixture.

```sh
npm run fixtures:release
PROJECT_INPUT=release-fixtures/layered-12x10.psd npm run test:project -- --browser=chromium --width=12 --height=10 --layers=3
```

- `PROJECT_INPUT` accepts PSD, PNG, JPEG or WebP. `PROJECT_REFERENCE` accepts a raster reference. With no reference, raster images use the browser decoder and PSDs only get round-trip checks. The edit step requires room for one more full-size layer.
- `--tolerance=N` applies only to the initial comparison and defaults to zero. A mismatch produces a nonzero exit after the round trips. A report of accurate persistence can accompany a failed reference check.
- `PROJECT_EXPECTED` optionally supplies JSON with `width`, `height`, `layerCount` or a bottom-to-top `layers` array. Use one object per layer. For example, `{"layers":[{},{"hasMask":true,"clipped":false},{"visible":false}]}` checks the mask, clipping state and hidden marker in the fixture.
- Use `chromium`, `firefox`, `webkit`, `chrome` or `msedge`. The test uses a loopback preview, blocks external page requests, copies inputs under generic names and removes temporary copies on exit. It prints aggregate differences. Keep private inputs and diagnostic logs out of pull requests.

All six [full-size tests](large-image-and-psd.md) passed on this build. The 15.96 MP layered PSD checks exercise raster masks and history. The clipping fixtures are smaller. Both 16 MP JPEG paths returned matching filtered pixels. No run recorded an out-of-memory event.

## Upgrade from the shipped RC2 app

Download the distribution ZIP and checksum from the [RC2 release](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.2). Verify the archive before extraction. Its SHA-256 is `5cd13c47266b4182a349a947481c8e0da768cd7c58ddf3b9b7dc5b7d1e55a0ef`. Extract into a separate directory and point `UPGRADE_PREVIOUS_DIST` at its absolute `dist` directory. Keep the current build in the checkout.

```sh
npm run build
npx playwright install chromium
npm run test:upgrade -- chromium --rc2
```

The `--rc2` option selects the installed version 2 workflow. CI verifies the pinned archive before running this check in Chromium and Edge. The existing RC1 tests continue to check version 1 compatibility.

- **Installed Chrome 158 on macOS.** The latest repeat upgraded worker `310ff87847cb` to `d76eb843c7d3` after an interrupted install. A cold offline launch transferred zero bytes over the network. Restore and manual Load preserved the four-layer RC2 project.
- **Earlier installed Chromium 151 and Chrome 158 runs on macOS.** RC2 saved a masked PSD with four layers including an adjustment. A forced HTTP 503 during precaching left the old worker active, the old shell usable offline and the recovery record unchanged. Retrying replaced worker `310ff87847cb` with `64b416a081a6` (SHA-256 prefixes). After the server and browser stopped, a cold standalone launch used the service worker with zero network transfer. Restore and a separate JSON reload preserved the active layer, adjustment, masks, 12 × 10 flattened output and 6 × 5 active export.
- **Two projects in one installed Chromium profile.** A separate local run also opened the nine-layer design in another RC2 window and added a visible brush edit. Two independent recovery records survived the same interruption and retry. Both reopened offline. The ten-layer project matched its RC2 download and exported pixels.
- **Linux shortcut.** In an isolated Linux ARM64 container with Xvfb, Chromium 151 generated a desktop entry. After upgrade, the new bundle loaded offline with zero bytes transferred and the old entry script was absent from the cache. With the server stopped and Chromium closed, GLib launched the unchanged desktop entry into a new app window. Enter restored the four-layer project and Ctrl+S saved matching data. Worker timing was measured on the offline reload before exiting. The shortcut check verified a new process, app window and saved result.

## Still open

Prioritize nested compositions 1 and 5, interacting hue and lightness ranges, double strokes, mixed stroke styles and document adjustments over transparency. Check the four differing WebKit pixels in composition 4. Obtain a source export for `blend-and-clipping.psd`. Repeat upgrades at the intended deployment origin with real desktop shortcuts and a physical network disconnect. The Linux launch used a virtual display. Physical iOS Safari and Android Chrome, older hardware, native-speaker review and screen-reader sessions remain open. Stable promotion stays blocked.
