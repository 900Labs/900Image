# Large-image and layered PSD checks

These results cover the development build after RC2. The [published RC2 matrix](0.9.0-rc.2-validation-matrix.md) remains the record for that release.

## Run the checks

Install the locked dependencies and build once. The scripts serve the build on loopback and generate their own inputs. No personal photos or project files are needed.

```bash
npm ci --strict-peer-deps --engine-strict
npm run build
npx playwright install chromium firefox webkit
npm run test:large-image -- --size=smoke
npm run test:psd -- chromium firefox webkit
```

CI checks the 512 × 512 worker threshold in Chromium and a 20 × 14 PSD in Chromium, Firefox, WebKit and Edge. To exercise the full image sizes, run the following separately on a machine with enough free memory.

```bash
npm run test:large-image -- --size=full
npm run test:psd -- --large chromium firefox webkit
```

Use `--browser=chrome` for the installed Chrome raster test. The PSD script also accepts `chrome` or `msedge` when installed. To measure worker and fallback separately, add `--mode=worker` or `--mode=fallback` to the raster command. Compare the two printed `filtered_sha256` values from the same browser and input. The default comparison checks this automatically.

## What the tests establish

- **JPEG editing.** A repeatable 4000 × 4000 image combines gradients and fine texture. Sharpen must return a completed 64,000,000-byte worker buffer. A second run disables workers. Both must change the image and produce identical decoded PNG pixels. Undo must restore the original pixels. Reopening the downloaded project and restoring the IndexedDB copy must each return the filtered pixels. The test advances the page clock by 31 seconds and waits for a committed record before reloading.
- **PSD import.** A 4000 × 3990 version of the same small reference artwork contains six raster layers, nested groups, a hidden ancestor, Multiply blending, negative offsets and four mask cases. The test checks layer order, effective opacity, visibility, mask alpha and selected composite colors. It compares all decoded pixels after project reload, rejection of a too-deep PSD and Undo of an unsaved rename. Verification runs in a separate tab after the editor closes and hashes the PNG in strips.

## Measurements on 12 December 2026

The production service worker had SHA-256 prefix `3b8951a0b484`. Each attempt used a fresh Linux ARM64 Playwright 1.62.0 container with two CPUs, no external network, 256 MiB of shared memory and no swap. An earlier run in installed Chrome on macOS also passed the full JPEG comparison and PSD workflow separately without a container cap.

| Input and browser | Memory cap | Peak in bytes | Outcome |
| --- | ---: | ---: | --- |
| JPEG, Chromium worker | 1536 MiB | 1,610,612,736 | First Restore crashed. Three repeats passed. |
| JPEG, Chromium fallback | 1536 MiB | 1,610,612,736 | Three passes |
| PSD, Chromium | 2048 MiB | 1,520,304,128 | Passed |
| PSD, Firefox | 2560 MiB | 1,873,719,296 | Passed |
| PSD, WebKit | 2560 MiB | 2,470,359,040 | Passed |
| PSD, WebKit repeat | 2560 MiB | 2,357,321,728 | Passed |

The JPEG was 3,633,207 bytes. In the first worker run, Sharpen, Save, Undo and manual Load passed. The container recorded one out-of-memory kill while Chromium restored the autosave. All six repeats reached the limit. They completed recovery and returned identical filtered pixels, a 55,832,957-byte project and a 41,874,407-byte PNG. The 3,046,514-byte layered PSD passed all four checks without an out-of-memory event.

The same recovery crash occurred on the preceding build (`5d2acf6c`, service worker `d76eb843c7d3`) in one of three worker runs. All three fallback runs passed. The problem remains open. Save a project file before closing a large image. The test decodes and hashes full PNGs in the editor tab.

In a separate diagnostic on the development build, we ran the worker test three times with its usual pixel checks and three times with all five checks deferred until the editor closed. All three immediate runs passed. Two deferred runs passed. The other stopped during recovery, before pixel verification began, with two out-of-memory kills. All six reached the same cap. Deferring verification alone did not prevent the failure.

The Linux cgroup counter `memory.peak` includes the browser, runner, fixture generation and cached files. These measurements cannot establish the editor's memory use alone or minimum device RAM. For comparable measurements, prepare dependencies and the build before isolating the network, start one process per container, set the memory and memory-plus-swap limits equal and record `memory.peak` and `memory.events` before exit.

Earlier WebKit runs hit the 2560 MiB limit. Moving pixel verification out of the editor still left a failure during Undo. The editor now requests frequent pixel readback for layers of at least 16 MiB and releases superseded canvases. Both WebKit repeats above used the original limit and included an additional export after Undo.

## Remaining coverage

The generated PSD uses 8-bit pixels. Unit tests cover admission estimates for higher bit depths and CMYK. The [follow-up on independently authored designs](project-compatibility.md) found one original 8-bit PSD with a maximum channel difference of 17, four with differences of five or less, four exact matches and one without a reliable reference. Isolated groups, masks, clipping and layer effects need further comparison with original renders. See the [PSD limitations](../user-guide.md) before relying on an import.

The tests do not establish responsiveness on older hardware, physical touch behavior or native picker support. Physical iOS Safari and Android Chrome checks remain open. Stable promotion stays blocked.
