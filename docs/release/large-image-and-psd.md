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

CI checks the 512 × 512 worker threshold in Chromium. Chromium, Firefox, WebKit and Edge also check a 20 × 14 PSD and a 1152 × 1152 project with a layer and mask. Both embedded PNG URLs exceed four million characters. The recovery test compares both PNGs byte for byte after manual Load and after Restore. To exercise the full image sizes, run the following separately on a machine with enough free memory.

```bash
npm run test:large-image -- --size=full
npm run test:psd -- --large chromium firefox webkit
```

Use `--browser=chrome` for the installed Chrome raster test. The PSD script also accepts `chrome` or `msedge` when installed. To measure worker and fallback separately, add `--mode=worker` or `--mode=fallback` to the raster command. Compare the two printed `filtered_sha256` values from the same browser and input. The default comparison checks this automatically.

For phase measurements, add `--memory` to a single-mode JPEG run in a dedicated Linux container with cgroup v2. Start a fresh container for each run. Prepare dependencies and the build first, disable external networking, and set the memory and memory-plus-swap limits equal. Record the final kernel peak and out-of-memory counters even if the script fails. Without the required counters the script reports memory as unavailable and still tests the image.

## What the tests establish

- **JPEG editing.** A repeatable 4000 × 4000 image combines gradients and fine texture. Sharpen must return a completed 64,000,000-byte worker buffer. A second run disables workers. Both must change the image and produce identical decoded PNG pixels. Undo must restore the original pixels. Reopening the downloaded project and restoring the IndexedDB copy must each return the filtered pixels. The test advances the page clock by 31 seconds and waits for a committed record before reloading.
- **PSD import.** A 4000 × 3990 version of the same small reference artwork contains six raster layers, nested groups, a hidden ancestor, Multiply blending, negative offsets and four mask cases. The test checks layer order, effective opacity, visibility, mask alpha and selected composite colors. It compares all decoded pixels after project reload, rejection of a too-deep PSD and Undo of an unsaved rename. Verification runs in a separate tab after the editor closes and hashes the PNG in strips.

## Measurements on 12 December 2026

The development build had service worker SHA-256 prefix `d4b565e9c0ce`. Each attempt used a fresh Linux ARM64 Playwright 1.62.0 container with two CPUs, no external network, 256 MiB of shared memory and no swap. Installed Chrome on macOS also passed the full JPEG workflow without a container cap.

| Input and browser | Memory cap | Highest peak in bytes | Outcome |
| --- | ---: | ---: | --- |
| JPEG, Chromium worker | 1536 MiB | 1,499,381,760 | Six passes |
| JPEG, Chromium fallback | 1536 MiB | 1,610,612,736 | Six passes |
| PSD, Chromium | 2048 MiB | 1,427,759,104 | Passed |
| PSD, Firefox | 2560 MiB | 2,055,233,536 | Passed |
| PSD, WebKit | 2560 MiB | 2,285,199,360 | Passed |
| PSD, WebKit repeat | 2560 MiB | 2,278,150,144 | Passed |

Each JPEG mode ran three times with phase measurements and three times without them. The 3,633,207-byte JPEG produced a 55,832,957-byte project and a 41,874,407-byte PNG. Every run recovered the same filtered pixels. One instrumented fallback reached the total limit during the last export. No out-of-memory event occurred on the new build. The layered PSD was 3,046,514 bytes.

### Memory during recovery

The native image reader now uses short-lived Blob URLs for large layer and mask PNGs. To compare the builds, we ran the same instrumented script against the previous production bundle (`b1260724`, worker `3b8951a0b484`) and the new one. Each column covers three worker and three fallback attempts. The table gives the median of each phase’s sampled peak anonymous memory in MiB, with the range in parentheses.

| Phase | Previous build | New build |
| --- | ---: | ---: |
| Manual Load and export | 1,147 (978–1,277) | 834 (780–952) |
| Autosave | 1,062 (1,028–1,276) | 884 (756–1,057) |
| Reload to recovery dialog | 1,053 (1,016–1,259) | 719 (594–785) |
| Restore to layer ready | 1,420 (1,183–1,452) | 924 (846–1,077) |

All six control runs completed this time and reached the container cap. Only one of the six instrumented runs on the new build reached it. The median sampled peak during Restore fell by about 35%. The older failures were intermittent, so the successful repeats do not establish a safe minimum for other systems.

The script samples anonymous memory every 25 ms and at phase boundaries. It can miss short spikes. The kernel’s cumulative `memory.peak` also includes the browser, test runner and file cache. The numbers cannot establish the editor’s memory use alone or minimum device RAM.

### Earlier failures

On the previous build, the initial worker run stopped during Restore after Save, Undo and manual Load passed. All six repeats completed at the cap. One of three worker attempts on `5d2acf6c` also crashed during Restore. Moving PNG checks until after closing the editor still left one failure in three attempts. A separate probe before this change reproduced the crash in two of three worker attempts and passed all three fallback attempts.

Earlier WebKit runs hit the 2560 MiB limit. Moving pixel verification out of the editor still left a failure during Undo. The editor now requests frequent pixel readback for layers of at least 16 MiB and releases superseded canvases. Both WebKit repeats above used the original limit and included an additional export after Undo.

## Remaining coverage

The generated PSD uses 8-bit pixels. Unit tests cover admission estimates for higher bit depths and CMYK. The [follow-up on independently authored designs](project-compatibility.md) found one original 8-bit PSD with a maximum channel difference of 17, four with differences of five or less, four exact matches and one without a reliable reference. Isolated groups, masks, clipping and layer effects need further comparison with original renders. See the [PSD limitations](../user-guide.md) before relying on an import.

The tests do not establish responsiveness on older hardware, physical touch behavior or native picker support. Physical iOS Safari and Android Chrome checks remain open. Stable promotion stays blocked.
