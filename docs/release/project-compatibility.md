# Real projects and installed upgrades

The original import comparisons cover the development build after RC2 on 12 December 2026. **Keep the original PSD.** Of the nine original 8-bit PSDs with usable references, four matched exactly, four were within five levels per channel and one differed by up to 17 levels. One file lacks a reliable reference. The two 32-bit files had separate checks. All fourteen inputs, including two JPEGs, preserved the imported result through editing, saving and reopening in Chromium and WebKit.

On 14 December 2026 we repeated the original 12 PSD and two JPEG cases in Chromium and WebKit on workers `452452060eeb` and `481214dc1911`. In all 28 cases per build, Save and Load preserved layers, masks, the active layer and rendered pixels before and after a visible brush edit. These repeats checked persistence against the imported image. The source fidelity comparisons below remain separate.

## What changed

- The editor imports simple closed RGB shapes as pixel layers when their color channels are absent. A lone shape with a confirmed merged image keeps its saved antialiasing. Files with no usable layers fall back to the merged image. An 8-bit transparency test checks for a white fringe.
- [Live clipping](../user-guide.md#clipping-layers) preserves the base layer's coverage. Lighter Color and Darker Color compare whole pixels. Save and recovery use version 3 when a project contains clipping or either of these blend modes, including hidden layers. The published RC2 editor cannot read version 3.
- The editor draws supported linear and reflected gradient overlays as pixels. Active group masks combine with child masks on each base. The resulting mask is editable. Separate group controls and gradient stops are unavailable.
- Supported Brightness/Contrast, Curves, Hue/Saturation, Colorize, Invert and Exposure settings become pixel layers. An adjustment can share a clipping base or affect the opaque artwork below it, including in simple Pass Through groups. Editing a lower layer does not regenerate the copies.
- Eligible nested Normal and Screen groups get a visible **/ Composite** layer over hidden editable sources. The importer builds this copy from the original layers and supported adjustments. An unsupported or over-budget group keeps the ordinary layer import.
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
- In `stroke-effects.psd`, alpha differences fell from 6,615 to 6,396 in Chromium and from 6,614 to 6,395 in WebKit. Mixed styles remain visibly different. The stored alpha agreed across two independent decoders. This sample includes translucent gradient fills and strokes with gradient and pattern fills.
- In `double-stroke-effects.psd`, an outside stroke and an inside stroke now share the original clipping base. The four-layer result matched all 1,024 pixels in both browsers, down from 200 differing pixels. The editor skips independent inside paint on translucent raster edges where a second draw would raise opacity.
- `masks3.psd` has a group mask over a single child. Both browsers matched within one level across all 1,024 pixels. The next test checks overlapping children.

### Overlapping masks and clipped color adjustments

The [nested composition](https://github.com/psd-tools/psd-tools/blob/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/adjustments/adjustment_nested_composition_1.psd) contains three overlapping raster layers under a soft mask. Its [reference PNG](https://github.com/psd-tools/psd-tools/blob/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/adjustments/adjustment_nested_composition_1.png) matched the embedded composite. The full file also uses nested blending, Curves and Exposure. The [group comparison](#nested-and-isolated-adjustments) measures the whole file.

To isolate the mask, we copied just those three raster layers, their offsets and the group mask into a separate test over white. We independently composited their pixels in floating point, applied the group mask once and blended the result over white. Of 40,000 pixels, 338 previously differed by more than two levels. Both browsers reduced that count to zero. The maximum difference went from 89 to one in Chromium and two in WebKit. The lower masks reflect the initial overlap and can need editing if layers move.

We also tested direct clips built from the source pixels and settings of two files in the same [adjustments collection](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/adjustments). We compared the first 168 rows of each selected region with the corresponding saved pixels. The separate table below covers complete files.

- All four 50-pixel-wide regions of `curves_rgb.psd` stayed within one level across 33,600 pixels. Both browsers differed at 870 pixels.
- The leftmost 50-pixel-wide region of `huesaturation_rgb.psd` uses saturation +100. Rounding the lightness adjustment before applying saturation reduced the mean absolute RGB error from 1.26 to 0.092 levels per channel. The largest near-gray error fell from 63 to two. Both browsers reduced the number of pixels outside two levels from 3,060 of 8,400 to zero.

### Complete adjustment stacks

For these 200 × 200 PSDs we compared each browser export with the saved composite. These comparisons measure initial rendering. They are separate from the 28 editing checks above. The previous column uses the same inputs on the [development build after PR #28](https://github.com/900Labs/900Image/commit/5d2acf6cc32345ec78fee14b5cfc9cc5f53c63b2).

| File | Layers imported | Previous maximum channel difference | Current maximum in both browsers |
| --- | ---: | ---: | ---: |
| `adjustment_clipping.psd` | 7 | 0 | 0 |
| `curves_rgb.psd` | 9 | 9 | 9 |
| `huesaturation_rgb.psd` | 9 | 116 | 46 |
| `huesaturation_lightness_rgb.psd` | 9 | 103 | 7 |
| `huesaturation_saturation_rgb.psd` | 9 | 22 | 22 |
| `huesaturation_colorize_rgb.psd` | 9 | 2 | 2 |

The seven-layer example combines three clipped curves, an adjustment over the document and a final curve clipped to that adjustment. All 40,000 pixels matched in both browsers. In the complete `curves_rgb.psd`, 24 pixels in Chromium and 29 in WebKit differed by more than two levels. All six examples preserved every alpha value.

In the mixed hue example, pixels more than two levels off fell from 8,975 to 1,963 in Chromium and from 8,987 to 1,971 in WebKit. For targeted lightness, the count fell from 16,662 to 104 in Chromium and from 16,665 to 105 in WebKit. The saturation-only and Colorize measurements held steady. Mixed hue and saturation ranges remain approximate.

### Nested and isolated adjustments

We compared the five `adjustment_nested_composition` PSDs with their companion PNGs from the same revision. The table compares the largest absolute difference in any channel against the same examples after PR #28. Both browsers preserved every alpha value.

| File number | Layers imported | Previous maximum | Chromium | WebKit |
| --- | ---: | ---: | ---: | ---: |
| 1 | 12 | 164 | 16 | 16 |
| 2 | 5 | 4 | 4 | 4 |
| 3 | 8 | 4 | 4 | 4 |
| 4 | 8 | 0 Chromium, 22 WebKit | 0 | 22 |
| 5 | 6 | 253 | 1 | 2 |

File 1 contains a masked Pass Through subgroup inside an isolated Normal group. The importer applies Curves and Exposure to the group’s own colors, then blends the masked result with the local backdrop. The number of pixels more than two levels off fell from 35,352 to 1,761 in Chromium and from 35,354 to 1,904 in WebKit. The Divide and Hard Mix branches have no visible paint here. This example does not establish support for those blend modes.

In file 4 all 1,024 pixels matched in Chromium. WebKit differed at four pixels, two by a single level. In file 5 the two Normal subgroups start on transparency. The outer Screen blend runs once against the document. Both browsers reduced the number of pixels outside two levels from 604 to zero.

Two isolated Normal groups import a base, an adjustment and a clipped black layer. The saved composites contain RGB over white. We checked alpha separately on all 64,000 pixels and compared the 28,800 visible pixels over white. In both browsers `adjustment_clip_normal.psd` matched exactly and `adjustment_clip_huesaturation.psd` differed by at most one level. Both retained every alpha value.

### Translucent strokes, group opacity and overlapping hue ranges

On 26 December 2026 we compared 18 [pinned PSDs](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files) on builds `8236787a4b5f` and `58c2ae0d2eb1`. Two files produced different pixels from the earlier build. We compared each export with the saved composite in the PSD.

| Measurement | Chromium before | Chromium after | WebKit before | WebKit after |
|---|---:|---:|---:|---:|
| `stroke-effects.psd` pixels with different alpha | 6,396 | 4,427 | 6,395 | 4,405 |
| `huesaturation_rgb.psd` pixels off by more than two levels in any RGB channel | 1,963 | 1,636 | 1,971 | 1,646 |

Some pixels moved further from the reference. For hue, 1,107 pixels improved and 141 worsened in Chromium. In WebKit, 1,104 improved and 141 worsened. For strokes we also checked the largest error across alpha and RGB over white. Chromium improved at 2,541 pixels and worsened at 55. WebKit improved at 2,554 and worsened at 45. The largest errors remained 255 levels for strokes and 46 for hue. Mixed styles and overlapping color ranges still need visual comparison.

Both files preserved layers, masks, the active layer and rendered pixels after Save and Load before and after a brush edit in each browser. The other 16 imports were pixel-identical to the earlier build in each browser. They covered three other Hue/Saturation files, Curves, clipped and nested adjustments, three mask examples, `clipping-mask2.psd` and six stroke examples.

A separate generated test puts overlapping red and green paint in half-opacity Normal and Pass Through groups. It checks soft, white and black mask pixels over transparency and opaque blue. At half mask coverage, the expected combined alpha is 64 of 255. The browser check requires exact stored masks and reload, allows one level for partial alpha and allows up to two premultiplied color levels at that overlap. Original paint stays editable. The masks reflect the overlap at import time.

### Gradient and pattern outlines

On 26 December 2026 we repeated the [18-file comparison](#translucent-strokes-group-opacity-and-overlapping-hue-ranges) against `58c2ae0d2eb1`. Only `stroke-effects.psd` changed. It now opens with 32 layers instead of 30. The two additional **/ Stroke** layers contain the gradient and pattern outlines around fading rectangles. Both browsers matched the saved image exactly at all 746 pixels that had been fully transparent instead of fully opaque.

| Measurement for `stroke-effects.psd` | Chromium before | Chromium after | WebKit before | WebKit after |
|---|---:|---:|---:|---:|
| Pixels with different alpha | 4,427 | 3,679 | 4,405 | 3,657 |
| Pixels off by more than two levels in alpha or RGB over white | 3,586 | 2,826 | 3,557 | 2,797 |
| Largest difference in any channel | 255 | 248 | 255 | 248 |

The maximum channel error per pixel fell at 782 pixels and rose at none in either browser. All 352 straight side pixels on each new outline matched exactly. Corners, raster edges and complex shapes can still differ. The other 17 files matched their previous imports in both browsers.

The generated browser checks verify the original paint, separate editable outlines and Save and Load. They also require the importer to skip a pattern when one saved side pixel is stale or another layer supplies the same colors. The file reader can omit pattern scale and transparency, so these checks cover a limited set of embedded tiles.

### Raster rectangle and ellipse outlines

On 26 December 2026 we ran the [18-file comparison](#translucent-strokes-group-opacity-and-overlapping-hue-ranges) in Chromium and WebKit on builds `ce9ff8ccc06d` and `cfaa3227d053`. We used the opaque corner in `outside-stroke.psd` to measure the falloff of a three-pixel outline. Its first two corner samples have alpha 195 and 90. In the separate `stroke-effects.psd` file, the following regions matched the saved image exactly in both browsers for alpha and RGB over white.

| Region including the stroke | Pixels checked | Different before | Different after |
|---|---:|---:|---:|
| Raster Rectangle | 784 | 633 | 0 |
| Raster Ellipse | 676 | 487 | 0 |
| Raster OutsetFrame | 644 | 388 | 0 |

Across the whole mixed-stroke file, the maximum channel difference per pixel fell at 1,508 pixels and increased at none. Alpha differences of at least 128 fell from 832 to 220 in each engine. Total alpha mismatches fell from 3,679 to 2,171 in Chromium and from 3,657 to 2,149 in WebKit. Centered raster strokes and complex shapes can still differ by up to 244 levels. The other 17 imports and the earlier gradient and pattern row were unchanged.

An offline Linux Firefox repeat of all 18 files also found 1,508 improved pixels, none worse and the other 17 imports unchanged. The 32-layer project retained both edits after a two-tab interruption in Chromium, WebKit, Firefox and installed Chrome. In Chromium and WebKit the same check passed with workers disabled.

The new calculation is limited to isolated fading paint with a single three-pixel solid Normal outside stroke at full opacity. Separate generated rectangle and ellipse cases use no saved preview. They compare the editable paint with an unstyled copy in the same browser and verify the stroke along all four axes. Firefox can read a translucent red value of 255 back as 254. The analytic edge checks require exact alpha and allow one premultiplied color level at partial opacity. The unstyled comparison and the Save and Load checks require exact decoded pixels.

### Centered raster strokes

On 27 December 2026 we repeated the [18-file comparison](#translucent-strokes-group-opacity-and-overlapping-hue-ranges) in Chromium, WebKit and Firefox with builds `cfaa3227d053` and `1b14c64afc2f`. We compared alpha and RGB over white against the saved image. The 21 × 26 pixel region around Raster CenterFrame in `stroke-effects.psd` matched at all 546 pixels in each browser. Of these, 364 had differed before. No other pixel in the file changed. The other 17 exports were unchanged in each browser, including the solid centered strokes at widths of 1, 2, 3, 5 and 7 pixels.

| Alpha differences in the full mixed-stroke file | Before | After |
|---|---:|---:|
| Chromium and Firefox, each | 2,171 | 1,810 |
| WebKit | 2,149 | 1,789 |
| Differences of at least 128 levels, each browser | 220 | 111 |

At this stage two complex shapes accounted for the remaining large differences. Effect OutsetFrame had 60 and Effect InsetFrame copy had 51. The largest alpha difference was 244.

The refined calculation applies to a single solid three-pixel centered stroke on eligible fading raster paint. A generated rectangle with no saved preview checks 14 positions, including a corner and the stroke above the translucent center. It checks the original paint against the same unstyled rectangle and compares both layers and the composite across Save and Load. Separate tests keep the ordinary stroke when an opacity dip or stripe interrupts a fade.

The 32-layer project retained both versions after interrupted editing in two tabs in Chromium, WebKit, Firefox and installed Chrome. Chromium and WebKit also passed with workers disabled. Chromium retained the previous checkpoint when a new write exceeded its storage quota.

### One-pixel compound strokes

On 27 December 2026 we compared 46 [pinned PSDs](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files) on builds `b8a616b0e016` and `ce3479f422eb`. In Chromium, WebKit and Linux Firefox, 45 exports were pixel-identical to the earlier build. Only the two one-pixel strokes on compound shapes changed in `stroke-effects.psd`. All 30 other layers kept their pixels and settings. Save and Load preserved all 32 layers and the rendered result in each browser.

We compared alpha and RGB over white with the saved 8-bit Photoshop composite. A large difference means at least 128 levels in alpha or in an individual color channel. Counts below are per browser.

| Region | Large alpha differences, before → after | Largest alpha error, before → after | Large color differences, before → after | Largest color error, before → after |
|---|---:|---:|---:|---:|
| Effect OutsetFrame | 60 → 0 | 244 → 13 | 60 → 0 | 244 → 13 |
| Effect InsetFrame copy | 51 → 0 | 234 → 70 | 58 → 0 | 239 → 76 |

Across the file, the largest error per pixel decreased at 728 pixels and increased at 48. The largest increase was 33 levels. None of those 48 pixels ended more than 44 levels from the reference. Counting even a one-level difference, alpha mismatches fell from 1,810 to 1,606 in Chromium and Firefox and from 1,789 to 1,584 in WebKit. Four large color differences remain in the separate Raster InsetFrame region.

The importer traces the edge and holes without copying the saved preview. A generated PSD with no merged image checks both stroke positions, diagonal coverage, two holes, document edges and the original paint through Save and Load. Separate tests check curved edges, unsupported shapes, disagreement with stored pixels and fallback when there is too little work or memory available. See the [rendering limits](../architecture.md).

### Clipping and color overlays

On 27 December 2026 we compared 54 [pinned PSDs](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files) on builds `ce3479f422eb` and `4e7867004b2b`. Only [stroke-composite.psd](https://github.com/psd-tools/psd-tools/blob/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/effects/stroke-composite.psd) changed in Chromium, WebKit, Linux Firefox and installed Chrome 159. Chrome reloaded the cached editor and ran the comparison offline. In each browser the other 53 exports were pixel-identical to the earlier build.

We compared alpha separately and measured the largest RGB channel difference at each pixel over white against the saved Photoshop composite. All 65,536 alpha values matched on both builds. In each browser 6,037 pixels came closer to the reference and none moved further away. Both upper examples matched exactly. The lower examples with masked gradients still differ by up to two levels.

| Browser | Pixels with any RGB difference, before → after | At least 128 levels, before → after | Largest difference, before → after |
|---|---:|---:|---:|
| Chromium and Linux Firefox, each | 14,520 → 9,424 | 3,756 → 0 | 255 → 2 |
| WebKit | 14,416 → 9,612 | 3,756 → 0 | 255 → 2 |
| Chrome offline | 14,108 → 9,010 | 3,756 → 0 | 255 → 2 |

The original ten layers kept their paint, settings and four masks. Two solid color overlays, four rectangular borders and four inside strokes now appear as separate clipped pixel layers. Save and Load preserved all 20 layers and the rendered result in each browser.

Four generated files without a saved composite check the overlay alone, a two-pixel inset, a later clipped sibling, rectangular borders and a gradient above the clipped paint. The tests also check mask holes and partial opacity. Unsupported combinations or insufficient space can leave out the extra layers. See the [import limits](../architecture.md) and [editing instructions](../user-guide.md#clipping-layers).

### Editing and reopening all 31 files

We repeated both save and reload steps in Chromium and WebKit with 17 more files. These were the six complete adjustment stacks, the centered and inside stroke size tests, `stroke-effects.psd`, `double-stroke-effects.psd`, all five nested compositions and the two isolated groups.

All 34 additional cases preserved layers, masks, the active layer and rendered pixels before and after a visible brush edit. Together with the original 28 cases, all 62 preserved edits. This check compares each project with its own import. It can pass even when the initial import differs from the reference.

## Clipping and older readers

The browser suite generates fixtures for nested group masks, gradient overlays, Lighter Color, Darker Color, masked siblings, offsets, hidden and missing bases, vector fills, translucent clipping and Multiply. It also checks overlapping children under two soft masks, masked and consecutive clips, document adjustments over opaque and translucent paint, and a foreground above a Pass Through adjustment. Other cases exercise isolated groups, an offset-only Exposure control, Colorize, paired clipped strokes, inside and centered strokes, shadows, and both matching and stale text composites. The Screen case checks the partial-alpha backdrop against an independent export without the group in each browser. Translucent color checks for Curves and Hue/Saturation require exact overlay colors, exact composite alpha and at most one premultiplied channel step. The suite checks editable masks, exported pixels, project reload, releasing the last clip by keyboard and Undo. Run `npm run test:psd -- chromium firefox webkit` after building.

The translucent fixture exposed progressive color shifts. With alpha fixed at 128, six native PNG reloads reduced red from 199 to 187 in Linux WebKit. A separate Firefox check found that a dark channel rose from 1 to 7 over three reloads. The browser test now includes bright and dark channels and requires byte-identical layer PNGs across three consecutive save and reload cycles.

An additional local check used a 257 × 256 test image covering all 256 alpha levels. The saved layer PNG stayed byte-identical across three cycles in each of Linux Chromium, Firefox and WebKit. A [runtime check](../architecture.md) selects direct pixel restoration for supported RGBA PNGs on affected engines. Other PNG formats and engines without native decompression keep browser decoding.

The following comparisons used eleven additional [psd-tools files](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files). These are separate from the fourteen inputs above. The comparisons include alpha and ignore hidden RGB at fully transparent pixels.

- Six [clipping-alpha fixtures](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files/clipping-alpha) have companion PNGs. Both browsers matched every alpha value. The opaque control and `ordinary_passthrough.psd` matched exactly. The other four differed by at most four RGB levels at partial alpha.
- `clipping-mask3.psd` matched exactly. `clipping-mask.psd` and `transparency/clip-opacity.psd` stayed within two channel levels. For `clipping-mask5.psd` the saved RGB includes a white matte. Compositing over white matched exactly in Chromium. WebKit differed by one level at eight RGB pixels and had five alpha differences.
- `clipping-mask4.psd` uses Lighter Color over a group with Exclusion. Preserving the pass-through backdrop reduced 121 differing pixels to zero. All 1,024 rendered pixels matched in both browsers.

In Chromium and WebKit, a masked translucent stack and a separate pass-through stack with Lighter Color both saved as version 3. Advancing the browser clock by 30 seconds, waiting for the IndexedDB write, reloading and choosing **Restore** recovered each project except for its save time. Loading either file in the verified RC2 distribution produced an unsupported-version message. Saving the existing document again confirmed that its layers and active ID were unchanged.

## Interrupted editing and color profiles

On 26 December 2026, the development build (`48e5aff5336e` service worker) recovered two versions of each of seven public PSDs in Chromium and WebKit. All 14 runs preserved the imported layer order, active layer, settings, decoded paint and mask pixels, and exported composite at each recovery point. Only the save time could change.

The [pinned projects](#what-the-public-files-showed) were the nine-layer and eighteen-layer designs, `masks.psd`, `masks2.psd`, `clipping-mask2.psd`, `hidden-groups.psd` and [nested adjustment composition 1](#nested-and-isolated-adjustments). They imported as 3 to 23 layers. The comparisons start from what 900Image imported. The source fidelity differences above still apply.

1. Save a visible brush edit on a new layer. Load that project in a fresh browser context and wait for a committed recovery copy.
2. Hide part of the edit with a mask. Trigger a page exit checkpoint and abort the IndexedDB transaction after the write request succeeds. Check for an autosave warning and unsaved changes. Close the tab and restore the previous brush edit.
3. Paint the mask again and make the browser return an empty image for that mask. Check for a warning and no write. Retry successfully, close the tab and restore the updated mask. Compare each restored version against its own downloaded project and rendered PNG.

The injected cases suspend the periodic timer in those tabs. The regular recovery suite exercises the real timer. Earlier code could replace the good copy with an unreadable record when the encoder returned `data:,`. Separate Chromium checks on databases with and without a listing index now preserve the previous timestamp and project after that failure.

In a separate local check, Chromium reported a renderer crash after a visible mask stroke on the 23-layer input with its new brush layer. The test deliberately ended only that tab before a second checkpoint. A fresh tab restored the committed brush edit without the unsaved stroke. Repainting and retrying saved the new mask, which survived a second reopen. This check covered one renderer failure on desktop.

Two additional Chromium runs used a generated 2900 × 2900 PSD with two full-size layers and a mask. Adding paint and a mask brought the total to 33.64 and then 42.05 million pixels, above the 32 million pixel worker budget. Both versions recovered with workers available and with the Worker API removed. These desktop runs used no imposed memory cap.

### Two tabs and storage limits

The two-tab check keeps the interrupted writer open. A second tab restores the last good copy and saves a masked edit. The original tab then adds a layer, paints a contrasting mark and retries. That save must create a separate copy. After closing both writers, the test checks the actual database keys and the recovery chooser. Fresh tabs reopen each key and compare its layers, masks and rendered pixels with that writer’s downloaded files.

A separate Chromium run lowers the test origin’s storage allowance to 1024 bytes. Chromium can briefly accept writes using its earlier allowance. The test waits 35 seconds and requires the write request to succeed and the transaction to abort with `QuotaExceededError`. It checks the warning and unsaved marker, reopens the prior copy, restores the normal allowance and retries the masked edit in the same tab. A successful write under the reduced allowance fails this test.

The generated three-layer PSD and the pinned 23-layer `masks.psd` passed both checks locally on the `8236787a4b5f` build. On the larger input, both browsers recovered the 24-layer and 25-layer versions separately. Only Chromium ran the quota check. The three generated-fixture cases also passed in an offline Linux container.

Both checks control tab visibility and page exit events so that only the requested checkpoints run. The ordinary recovery suite covers the periodic timer and normal tab behavior.

### Embedded Display P3

A separate test seeded two translucent masked layers at 2900 × 2900 and 1800 × 1800 directly in a fresh recovery store. All four PNGs contained an `iCCP` chunk and exceeded the bitmap size threshold. Their combined 23.3 million pixels fit the worker budget. Chromium and WebKit each returned a fallback from the recovery worker and terminated it. Both also passed with the Worker API removed.

In all four runs the downloaded layer metadata and all four decoded pixel hashes matched the same browser’s native image decode, canvas draw and PNG round trip with equivalent readback settings. This verifies recovery after browser color conversion. It does not establish preservation of the original ICC bytes, agreement between browsers or PSD color management.

### Canvas loss and stalled Save

Local checks used production build `8236787a4b5f` (service worker hash prefix). The tests simulated browser failures. They do not measure how often a device runs out of memory.

**Restore.** On `3a0e7a21`, clearing the first layer and reporting its context lost while drawing the second could leave the first layer blank in the next recovery copy. The new build rejected all six injected failures across Chromium and WebKit. Each browser covered an early loss, a later loss and a later loss with larger layers (2851 × 2851 and 1789 × 1789). Chromium used transferred bitmaps for the large case and WebKit drew on the page.

In all six cases the chooser stayed open and the two-layer checkpoint kept its timestamp. After retrying, adding a layer and triggering a checkpoint, the first layer’s sampled pixel was fully opaque, matching all four controls. Unit tests in `editor-history.test.ts` also cover lost paint and mask contexts during outgoing readback and protect Undo and Redo before Load or Restore can clear oversized history.

**Save.** On a masked 2851 × 2851 project with an added layer, the first bitmap request rejected and the mask request stayed pending. On `3a0e7a21`, Save waited for the 30-second timeout and required another click. Chromium downloaded once on the first click in each repeat on the new build, after 168 ms with workers available and 157 ms without. Samples from the paint, mask and added layer matched expectations. These are individual observations. A capture that stalls without any rejection still has a 30-second deadline.

To repeat the permanent regression cases, run `npx vitest run src/lib/__tests__/editor-history.test.ts src/lib/__tests__/project-save.test.ts`. The browser simulations above were separate local checks.

## Repeat a project check

After a production build, use a local file and optionally an independent reference PNG. Supply the paths through environment variables. The command below uses the repository fixture.

```sh
npm run fixtures:release
PROJECT_INPUT=release-fixtures/layered-12x10.psd npm run test:project -- --browser=chromium --width=12 --height=10 --layers=3 --recovery
PROJECT_INPUT=release-fixtures/layered-12x10.psd npm run test:project -- --browser=webkit --recovery --fork
PROJECT_INPUT=release-fixtures/layered-12x10.psd npm run test:project -- --browser=chromium --recovery --quota
npm run test:profile -- chromium
npm run test:profile -- webkit --no-workers
```

- `--recovery` adds the interrupted edits above. Allow room for the new layer and its mask. Add `--no-workers` to remove the Worker API during recovery. Omit `--recovery` for the two ordinary round trips.
- Add `--fork` to `--recovery` for the two-tab check. Allow space for a second new layer. CI runs this case in Chromium and WebKit.
- Use `--recovery --quota` in Chromium for the browser-enforced storage refusal. It runs separately from `--fork` and replaces the simulated encoder failure in that run.
- Run `test:profile` in Chromium and WebKit with and without `--no-workers`. It generates its own inputs and requires embedded Display P3 support. CI uses the repository PSD in all four browser jobs and checks the synthetic profile in Chromium.
- `PROJECT_INPUT` accepts PSD, PNG, JPEG or WebP. `PROJECT_REFERENCE` accepts a raster reference. With no reference, raster images use the browser decoder and PSDs only get round-trip checks. The edit step requires room for one more full-size layer.
- `--tolerance=N` applies only to the initial comparison and defaults to zero. A mismatch produces a nonzero exit after the round trips. A report of accurate persistence can accompany a failed reference check.
- `PROJECT_EXPECTED` optionally supplies JSON with `width`, `height`, `layerCount` or a bottom-to-top `layers` array. Use one object per layer. For example, `{"layers":[{},{"hasMask":true,"clipped":false},{"visible":false}]}` checks the mask, clipping state and hidden marker in the fixture.
- Use `chromium`, `firefox`, `webkit`, `chrome` or `msedge`. The test uses a loopback preview, blocks external page requests, copies inputs under generic names and removes temporary copies on exit. It prints aggregate differences. Keep private inputs and diagnostic logs out of pull requests.

All four [full-size PSD checks](large-image-and-psd.md) passed with the 15.96 MP layered file, including raster masks and history. The clipping fixtures are smaller. After changing how large project PNGs are decoded in the earlier build (`d4b565e9c0ce`), all twelve 16 MP JPEG tests completed at 1536 MiB without an out-of-memory event. One fallback reached the total cap during export. The [memory comparison](large-image-and-psd.md#memory-during-recovery) includes the earlier crashes. The [two-copy stress test](large-image-and-psd.md#two-large-recovery-copies) tracks the additional memory needed when another tab saves a second 16 MP project. The [history and simultaneous save results](large-image-and-psd.md#recovery-history-and-concurrent-saves) distinguish the 128 MB saving in retained history from the peak memory needed to recover an image.

## Upgrade from the shipped RC2 app

Download the distribution ZIP and checksum from the [RC2 release](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.2). Verify the archive before extraction. Its SHA-256 is `5cd13c47266b4182a349a947481c8e0da768cd7c58ddf3b9b7dc5b7d1e55a0ef`. Extract into a separate directory and point `UPGRADE_PREVIOUS_DIST` at its absolute `dist` directory. Keep the current build in the checkout.

```sh
npm run build
npx playwright install chromium
npm run test:upgrade -- chromium --rc2
```

The `--rc2` option selects the installed version 2 workflow. CI verifies the pinned archive before running this check in Chromium and Edge. The existing RC1 tests continue to check version 1 compatibility.

- **Installed Chrome 159 on macOS.** On 26 December 2026, an interrupted upgrade kept the shipped offline app available. After a successful retry to `48e5aff5336e` and a cold offline restart, Restore and Load preserved the version 2 PSD project, including masks, adjustments and composite pixels.
- **Installed Chrome 158 on macOS.** On 14 December 2026, the test upgraded worker `310ff87847cb` to `452452060eeb` and, in a separate run, to `481214dc1911`. Both runs simulated an interrupted install before retrying. A cold offline launch transferred zero bytes over the network. Restore and manual Load preserved the four-layer RC2 project.
- **Earlier installed Chromium 151 and Chrome 158 runs on macOS.** RC2 saved a masked PSD with four layers including an adjustment. A forced HTTP 503 during precaching left the old worker active, the old shell usable offline and the recovery record unchanged. Retrying replaced worker `310ff87847cb` with `64b416a081a6` (SHA-256 prefixes). After the server and browser stopped, a cold standalone launch used the service worker with zero network transfer. Restore and a separate JSON reload preserved the active layer, adjustment, masks, 12 × 10 flattened output and 6 × 5 active export.
- **Two projects in one installed Chromium profile.** A separate local run also opened the nine-layer design in another RC2 window and added a visible brush edit. Two independent recovery records survived the same interruption and retry. Both reopened offline. The ten-layer project matched its RC2 download and exported pixels.
- **Linux shortcut.** In an isolated Linux ARM64 container with Xvfb, Chromium 151 generated a desktop entry. After upgrade, the new bundle loaded offline with zero bytes transferred and the old entry script was absent from the cache. With the server stopped and Chromium closed, GLib launched the unchanged desktop entry into a new app window. Enter restored the four-layer project and Ctrl+S saved matching data. Worker timing was measured on the offline reload before exiting. The shortcut check verified a new process, app window and saved result.

## Still open

Prioritize mixed stroke styles, overlapping hue ranges, combined group and child masks, and document adjustments over transparency. Check the four differing WebKit pixels in composition 4. Obtain a source export for `blend-and-clipping.psd`. Repeat upgrades at the intended deployment origin with real desktop shortcuts and a physical network disconnect. The Linux launch used a virtual display. Physical iOS Safari and Android Chrome, older hardware, native-speaker review and screen-reader sessions remain open. Stable promotion stays blocked.
