# Real projects and installed upgrades

These checks cover the development build after RC2 on 12 December 2026. **Keep the original PSD.** Six of twelve public PSDs had substantial differences when first opened. All fourteen tested images, including two JPEGs, preserved the imported result through editing, saving and reopening in both Chromium and WebKit.

## What changed

- A PSD can list layers that contain no color pixels. The editor now uses the saved composite as one Background layer when it finds no usable raster layers. An 8-bit transparency test checks the actual exported colors against a partially transparent reference.
- When editable pixels exist, the editor keeps them. A notice in all seven languages advises comparing the result with the original if the importer detects features such as clipping, vector fills, active effects or group masks. Detection is incomplete. A notice can also appear when a particular file happens to match.
- For artwork that must look exactly like the source, compare the export with a PNG from the authoring application. Use that PNG if you can work with a single layer. Retain the source for future edits.

## What the public files showed

Each run opened a new browser context, imported the source, exported PNG, saved JSON, created a blank canvas and loaded the JSON. It then added a layer, painted a contrasting mark and repeated the export and project comparison. Both round trips required identical decoded pixels, layer order, masks, metadata and active layer, excluding the save time. All 28 browser and input combinations passed both round trips. The following comparisons test the separate question of whether the initial import matches the source.

| Input | Layers imported | Initial result |
| --- | ---: | --- |
| Landscape 6 and Portrait 5 JPEGs | 1 each | Matched browser decoding at 1800 × 1200 and 1200 × 1800 including EXIF orientation. |
| `0layers.psd`, `group.psd`, `hidden-groups.psd`, `mask-index.psd` | 1, 2, 3, 1 | Exact matches to the saved composites. |
| Nine-layer design | 9 | At most one level per 8-bit channel differed. Chromium changed 1,505 pixels and WebKit changed 1,546 of 540,000. |
| Eighteen-layer design | 18 | 14,599 pixels differed, by up to 170 channel levels. |
| `masks.psd` and `masks2.psd` | 19, 3 | 144,553 pixels differed in the first. The second differed at 5,631 pixels in Chromium and 6,163 in WebKit. |
| `blend-and-clipping.psd` and `clipping-mask2.psd` | 5, 8 | 3,536 and 262,144 pixels differed. Each had differences as large as 255 channel levels. |
| `transparentbg.psd` | 1 merged | Previously rejected. All 15,000 alpha values and the RGB values of 2,460 fully opaque pixels matched the raw 32-bit reference in Chromium. |
| `300dpi.psd` | 1 | Only a white background appeared. The two vector fills have no raster payload. Chromium differed from the saved image at 4,220 of 15,000 pixels. |

The tests used the [EXIF orientation examples](https://github.com/recurser/exif-orientation-examples/tree/219294e144531b0c01247913cb58b6f5531b5081), the [nine-layer design](https://github.com/meltingice/psd.js/blob/35c8ba457f3d046012936efd3777e3e3d61097b9/test/fixtures/example.psd), the [eighteen-layer design](https://github.com/meltingice/psd.js/blob/35c8ba457f3d046012936efd3777e3e3d61097b9/examples/images/example.psd) and [psd-tools samples](https://github.com/psd-tools/psd-tools/tree/62d8a13ead3b50e20656be9770438fdbe0763ba1/tests/psd_files). File bytes matched the Git blobs at these revisions. Third-party files stay outside this repository and CI.

For the ten 8-bit PSDs, Pillow 12.3.0 read each embedded merged image directly into a PNG. Strict comparison failed for five. A separate one-level tolerance covered the nine-layer design only. For the two 32-bit files a separate Chromium check read the uncompressed big-endian float planes and compared alpha linearly and opaque RGB after a 1/2.2 power transform. Partially transparent RGB and color-managed appearance in other applications remain unverified. A saved composite can itself be stale.

## Repeat a project check

After a production build, use a local file and optionally an independent reference PNG. Supply the paths through environment variables. The command below uses the repository fixture.

```sh
npm run fixtures:release
PROJECT_INPUT=release-fixtures/layered-12x10.psd npm run test:project -- --browser=chromium --width=12 --height=10 --layers=3
```

- `PROJECT_INPUT` accepts PSD, PNG, JPEG or WebP. `PROJECT_REFERENCE` accepts a raster reference. With no reference, raster images use the browser decoder and PSDs only get round-trip checks. The edit step requires room for one more full-size layer.
- `--tolerance=N` applies only to the initial comparison and defaults to zero. A mismatch produces a nonzero exit after the round trips. A report of accurate persistence can accompany a failed reference check.
- `PROJECT_EXPECTED` optionally supplies JSON with `width`, `height`, `layerCount` or a bottom-to-top `layers` array. Use one object per layer. For example, `{"layers":[{},{"hasMask":true},{"visible":false}]}` checks the mask and hidden marker in the fixture.
- Use `chromium`, `firefox`, `webkit`, `chrome` or `msedge`. The test uses a loopback preview, blocks external page requests, copies inputs under generic names and removes temporary copies on exit. It prints aggregate differences. Keep private inputs and diagnostic logs out of pull requests.

The [full-size tests](large-image-and-psd.md) also passed. In the final 15.96 MP layered PSD check, the Linux Chromium container peaked at 1,370,742,784 bytes under a 2048 MiB cap. WebKit peaked at 2,413,363,200 bytes under a 2560 MiB cap. Both 16 MP JPEG paths reached their 1536 MiB limit and returned matching filtered pixels. No run recorded an out-of-memory event.

## Upgrade from the shipped RC2 app

Download the distribution ZIP and checksum from the [RC2 release](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.2). Verify the archive before extraction. Its SHA-256 is `5cd13c47266b4182a349a947481c8e0da768cd7c58ddf3b9b7dc5b7d1e55a0ef`. Extract into a separate directory and point `UPGRADE_PREVIOUS_DIST` at its absolute `dist` directory. Keep the current build in the checkout.

```sh
npm run build
npx playwright install chromium
npm run test:upgrade -- chromium --rc2
```

The `--rc2` option selects the installed version 2 workflow. CI verifies the pinned archive before running this check in Chromium and Edge. The existing RC1 tests continue to check version 1 compatibility.

- **Installed Chromium 151 and Chrome 158 on macOS.** RC2 saved a masked PSD with four layers including an adjustment. A forced HTTP 503 during precaching left the old worker active, the old shell usable offline and the recovery record unchanged. Retrying replaced worker `310ff87847cb` with `64b416a081a6` (SHA-256 prefixes). After the server and browser stopped, a cold standalone launch used the service worker with zero network transfer. Restore and a separate JSON reload preserved the active layer, adjustment, masks, 12 × 10 flattened output and 6 × 5 active export.
- **Two projects in one installed Chromium profile.** A separate local run also opened the nine-layer design in another RC2 window and added a visible brush edit. Two independent recovery records survived the same interruption and retry. Both reopened offline. The ten-layer project matched its RC2 download and exported pixels.
- **Linux shortcut.** In an isolated Linux ARM64 container with Xvfb, Chromium 151 generated a desktop entry. After upgrade, the new bundle loaded offline with zero bytes transferred and the old entry script was absent from the cache. With the server stopped and Chromium closed, GLib launched the unchanged desktop entry into a new app window. Enter restored the four-layer project and Ctrl+S saved matching data. Worker timing was measured on the offline reload before exiting. The shortcut check verified a new process, app window and saved result.

## Still open

Prioritize clipping, vector-only content, effects and masks against the six affected files. Repeat upgrades at the intended deployment origin with real desktop shortcuts and a physical network disconnect. The Linux launch used a virtual display. Physical iOS Safari and Android Chrome, older hardware, native-speaker review and screen-reader sessions remain open. Stable promotion stays blocked.
