# Large-image and layered PSD checks

These results cover the development build after RC2. The [published RC2 matrix](0.9.0-rc.2-validation-matrix.md) remains the record for that release.

## Run the checks

Install the locked dependencies and build once. The scripts serve the build on loopback and generate their own inputs. No personal photos or project files are needed.

```bash
npm ci --strict-peer-deps --engine-strict
npm run build
npx playwright install chromium firefox webkit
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
npm run test:psd -- chromium firefox webkit
```

CI checks the 512 × 512 worker threshold in Chromium. Chromium, Firefox, WebKit and Edge also check a 20 × 14 PSD and a 1152 × 1152 project with a layer and mask. Both embedded PNG URLs exceed four million characters. The recovery test compares both PNGs byte for byte after manual Load and after Restore. To exercise the full image sizes, run the following separately on a machine with enough free memory.

```bash
npm run test:large-image -- --size=full
npm run test:large-image -- --size=full --sessions
npm run test:large-image -- --size=full --concurrent
npm run test:chooser -- --full --memory
npm run test:chooser -- --full --memory --existing
npm run test:chooser -- --full --memory --profile-save
npm run test:chooser -- --full --memory --profile-save --existing
npm run test:chooser -- --full --profile-switch --check-reads
npm run test:chooser -- --full --profile-switch --check-reads --existing
npm run test:chooser -- --full --history --memory --paint
npm run test:chooser -- --full --history --memory --paint --existing
npm run test:chooser -- --full --history --heap
npm run test:chooser -- --full --history --heap --existing
npm run test:chooser -- --full --history --memory --existing --late-alpha --repeat
npm run test:chooser -- --full --history --memory --existing --late-alpha --repeat --paint
npm run test:chooser -- --full --history --memory --existing --late-alpha --repeat --paint --persistent
npm run test:chooser -- --full --history --memory --existing --late-alpha --direct --paint
npm run test:psd -- --single-session chromium
npm run test:psd -- --large chromium firefox webkit
```

Use `--browser=chrome` for the installed Chrome raster test. The PSD script also accepts `chrome` or `msedge` when installed. To measure worker and fallback separately, add `--mode=worker` or `--mode=fallback` to the raster command. Compare the two printed `filtered_sha256` values from the same browser and input. The default comparison checks this automatically.

The chooser test uses Chromium. Add `--chrome` for installed Chrome, `--existing` for an earlier version 1 database without the index, or `--persistent` for a disposable disk-backed profile. The default profile is temporary. Omit `--memory`, `--heap`, `--profile-save`, `--profile-switch`, `--expect-bitmaps`, `--paint`, `--repeat`, `--direct` and `--check-reads` for a run without instrumentation. Both `--memory` and `--check-reads` check page reads and recovery worker messages. For an older database with three large records, require three consecutive workers to finish, one per record. Each reply contains metadata and a count. For eligible large masked restores, require the selected key and timestamp, two bitmap transfers and worker termination. Neither operation should read the project on the page.

Use `--history` for two additional Save checks after Undo and Redo. The graded-mask CI checks use 2048 × 2048 projects to reach the 16 MiB history threshold and check black and white masks with partial transparency. On the existing database, `--repeat` clicks **Recover projects** five times in the same task each time the list reopens. Use `--direct` in place of `--repeat` for one immediate in-page click. Both options check read counts. Omitting both uses a normal Playwright click, which waits for the button to be ready. The `--late-alpha` flag makes the last paint pixel in each project translucent with midrange color values. Use `--full --history` to repeat the five downloads with 4000 × 4000 projects. The four CI commands with `--expect-save-worker` or `--expect-page-save` use 3000 × 3000. The latter requires two sequential PNG conversions on the page and no full-size data URL conversion. Use `--no-workers` to remove the Worker API from every page or `--no-save-worker` to block only the Save constructor. Blocking both recovery workers with `--no-list-worker --no-restore-worker` should restore the three page reads per older list and one per selection.

The standard paint fixture has constant blue in its opaque strips. With `--vary-rgb`, red and green span a wide range and blue takes 32 distinct values. Use `--wide-rgb` separately to span 0 through 255 in every channel of every opaque strip. The repeating blue ramp keeps these synthetic textures below the 80 MiB project limit. Use `--noise-rgb` separately for pseudorandom values in all three channels. The 4000 × 4000 noise fixture exceeded the file limit before the first Load. With `--full` this control alone uses 3600 × 3600 pixels. CI uses 2048 × 2048 for all three variants.

Use `--history --binary-mask` for the binary mask check. It uses 2048 × 2048 white and black masks with fully hidden and fully visible pixels. The third generated mask also has one pixel at half opacity at the very end. The test restores in reverse creation order, then uses Undo twice and Redo twice. All seven downloads must match the corresponding original project except for the save timestamp. Keep this case separate from `--full` and the two bitmap checks. A mask with only two alpha values can compress below the bitmap threshold.

Use `--heap` separately. The test records the reader’s JavaScript heap and backing storage before and after forcing garbage collection in Chromium. Collection changes later memory and timing, so the script rejects combining this option with `--memory`, `--profile-save` or `--profile-switch`.

Use `--profile-switch` without `--memory` to trace the third Restore. The script records page heap and backing storage after verifying download two, selecting copy three and restoring it. These counters exclude separate worker heaps. The profile follows transferred bitmaps or the page decoder through drawing and closure. Intermediate counters may arrive after more work has run. Check the reported response delay. Add `--expect-bitmaps` on the updated Chromium fixtures to require both paint and mask to close after drawing. Omit it for an older build or to examine fallback behavior.

Use `--paint` to advance the paused clock by 40 ms after each Restore, Undo and Redo and require a full-size source draw on the editor canvas. Keep these runs separate from the original paused-clock comparison.

Normally, `save-N` starts before clicking Save and ends when Playwright has completed the click and observed the download event. The separate `verify-N` phase includes waiting for the completed file and comparing its hash. A download event alone cannot establish that the saved file is complete.

Add `--profile-save` to time a download. The ordinary path reports the layer PNG, mask PNG and JSON assembly separately. The worker path reports bitmap capture, combined PNG and JSON encoding, Blob handoff and download completion. Chromium timestamps the calls independently of the paused page clock. The final window runs from the object URL request until Playwright reports a completed file. It includes browser and test overhead. With profiling enabled, the test waits for the file before starting `verify-N`. It hashes the downloaded JSON, excluding only the save timestamp.

With both profiling and memory counters enabled, the sampler requests a reading every 5 ms during Save and download, compared with 25 ms otherwise. It excludes readings that could cross a stage boundary. Check `missed_subintervals` and `dropped_samples`. A short stage can have no usable samples. Timings still work without memory counters.

For phase measurements, add `--memory` to the chooser test or a single-mode JPEG run in a dedicated Linux container with cgroup v2. Start a fresh container for each run. Prepare dependencies and the build first, disable external networking, and set the memory and memory-plus-swap limits equal. Record the final kernel peak and out-of-memory counters even if the script fails. A rise in the kernel kill counter fails a sampled run even if the downloads match. Without the required counters the script reports memory as unavailable and still tests the image.

## Rapid downloads and batch results

On 27 December 2026, the split Chromium PSD test issued 11 download requests in about 931 ms during the advanced cases. The eleventh click closed the Export dialog without starting a download. Changing the suggested filename or keeping the PNG URL alive for another 1.5 seconds did not help. An independent page alternating PNG and JSON downloads reproduced the missed start on click 11. Spacing those requests allowed all 144 files to complete. These measurements explain the local reproduction. The older hosted timeouts did not record the same events.

We repeated the extended sequence twice with the [shared download handling](../architecture.md) and the pending centered-stroke change together. Chromium and Playwright both counted 25 starts in the first profile and 129 in the second in each run. The PSD test still requires the download event within 20 seconds, checks the completed PNG and compares pixels after reopening the project. It does not retry missing downloads.

Before the change, Chromium started only ten downloads after successfully converting 50 PNGs. The browser smoke test now submits 51 generated images and checks that the 50 admitted files arrive in one ZIP. It checks every name, PNG signature and checksum, decodes representative colors and compares one separately downloaded PNG with its archive entry. Run `npm run fixtures:release` after building, then `npm run test:browser -- chromium firefox webkit`.

## What the tests establish

- **JPEG editing.** A repeatable 4000 × 4000 image combines gradients and fine texture. Sharpen must return a completed 64,000,000-byte worker buffer. A second run disables workers. Both must change the image and produce identical decoded PNG pixels. Undo must restore the original pixels. Reopening the downloaded project and restoring the IndexedDB copy must each return the filtered pixels. The test advances the page clock by 31 seconds and waits for a committed record before reloading.
- **Repeated recovery.** With `--sessions`, a second tab opens the original JPEG and saves a second checkpoint. After closing that tab, the first editor alternates between the original and sharpened copies four times without reloading. The current test then checks Undo and Redo across the last switch. Each new PNG must match the corresponding verified download byte for byte. The script hashes these repeat downloads as streams to avoid decoding another large image in the editor.
- **Two tabs due together.** With `--concurrent`, one tab holds the original JPEG and another holds the sharpened image. The test starts with an empty store, advances the shared clock, resumes normal timing and waits for two committed records. It rejects a hidden tab or page exit before both commits. After reloading, both restored PNGs must match their verified references, in either order. This test runs separately from `--sessions`.
- **Two tabs editing one copy.** The separate `npm run test:recovery -- chromium` test opens a shared 7 × 7 checkpoint twice. One tab inverts the image and the other converts it to grayscale. Where Web Locks are available, the test holds the autosave lock, checks that both tabs are waiting and verifies that the stored record stays untouched until release. It checks both stored pixels and edits whichever tab received the new key. The other copy must keep its pixel and timestamp.
- **PSD import.** A 4000 × 3990 version of the same small reference artwork contains six raster layers, nested groups, a hidden ancestor, Multiply blending, negative offsets and four mask cases. The test checks layer order, effective opacity, visibility, mask alpha and selected composite colors. It compares all decoded pixels after project reload, rejection of a too-deep PSD and Undo of an unsaved rename. Verification runs in a separate tab after the editor closes and hashes the PNG in strips.

For small PSD fixtures, the advanced cases start in a fresh browser profile. Use `--single-session` to repeat the original continuous sequence. Both modes check that the Export button is ready before the 20-second download wait begins. On failure, record the browser, fixture, stage, click, download and dialog status. Keep the first failure even if a repeat passes.

## Saving a masked project before Undo without workers

**26 December 2026.** Under the 1536 MiB limit, `5c31547c` completed all twelve [primary comparisons](#older-recovery-lists-and-save-without-workers). In five additional runs with the Worker API removed and `--save-retention` enabled, the kernel killed Chromium once during the third Save and once during the first Undo. All five runs reached the limit. The earlier probe took its first reading after Undo, too late to capture either failure. Three further attempts timed out waiting for a download without recording a kernel kill. Two stopped at the first Save and one at Save after Undo. The cause of those missing events is unknown.

Use three 4000 × 4000 masked projects in an older database. Restore each copy and check the download against the original, excluding its save time. Check the viewport and download again after Undo and Redo. Run each attempt in a fresh offline Linux Chromium container with two CPUs, 1536 MiB and no extra swap. Keep the fixture files until the profile closes.

```sh
npm run test:chooser -- --full --existing --paint --history --late-alpha --repeat --memory --no-workers --save-retention
```

For a separate diagnostic, append `--trace-retention`. This records anonymous memory across the container and backing storage in the reader before and after the third Restore, through the third download and at Undo. The counters overlap. Compare each with its own previous reading. The trace separates the download event, file completion and hash verification. The ordinary retention run keeps just the two readings around Save after Undo. Neither forces garbage collection. Extra probes can change timing, so also run without either retention flag and again without `--memory`.

A detailed trace remembers whether the editor showed a Save error, even if the notification disappeared. After a successful click, a download timeout reports `save_alert_seen` without recording the message. An unavailable reading, an absent event and a kernel kill are different outcomes. Check the final kill count even when every file matched.

### Page encoder comparison

On a single masked layer, the page captures both snapshots at the click, processes the mask first and writes paint first in the file. It converts up to sixteen Base64 fragments from each PNG read and tries to release the read buffer immediately. The raw read is at most 576 KiB. Each encoded fragment is at most 48 KiB. The 80 MiB project limit, stored copies, history budget and worker path are unchanged.

A trial that started both PNG conversions together lost Chromium during Undo. All 15 downloads matched across three pilot runs of the sequential build (service worker SHA-256 prefix `9a9f5f23b77f`). Reader backing storage after the verified Save following Undo was 66 MiB in all three runs, rounded to the nearest MiB. All three still reached the container limit. A completed run at that limit gives no assurance that another switch will succeed.

### Five repeats at the original limit

The production build matched the pilot byte for byte. The table compares five attempts per build with `--save-retention` and no detailed trace. For each attempt, take the highest sampled anonymous memory from the third Save, file verification and first Undo up to completion or termination. A stopped run includes only the phases it reached. All ten containers reached 1536 MiB including file cache.

| Build | Completed | Kernel kills | Median peak | Highest peak | Median reader backing after Save following Undo |
| --- | ---: | ---: | ---: | ---: | ---: |
| `5c31547c` | 3/5 | 2 | 1175 MiB | 1517 MiB | 78 MiB across 3 |
| Updated page encoder | 5/5 | 0 | 1234 MiB | 1392 MiB | 66 MiB across 5 |

All 25 updated downloads matched, with 25 viewport checks. Including the third Restore, the highest sampled peak fell from 1517 to 1443 MiB. The median for Undo alone rose from 1172 MiB across four attempts to 1234 MiB across five. The median time to the download event across observed saves rose from 2.05 seconds to 3.52 seconds. Those runs took place at different times under varying host load, so they cannot isolate a speed change. These small samples leave open the risk of a process kill and the cause of the earlier timeouts.

## Older recovery lists and Save without workers

**26 December 2026.** The previous draft at `2298791b` lost Chromium four times in twelve attempts. Blocking both recovery workers lost one third Restore. Removing the Worker API from every page lost three Redos, one with memory sampling off. The first build with smaller listing batches and sequential page encoding (service worker `b03078b4a1a2`) completed all twelve attempts with 60 matching files and 60 viewport checks. Eight of nine fallback runs still reached the container limit. A later guard (service worker `9fd54612f58c`) rejects sparse worker replies and unexplained gaps in the key list. See [draft #36](https://github.com/900Labs/900Image/pull/36) for the separate repeats.

Run each case three times in a fresh Linux Chromium container with two CPUs, a 1536 MiB memory limit, no extra swap and networking disabled. Seed three 4000 × 4000 masked projects in an older database. Reopen the list with five immediate clicks. Save and compare each restored project, then do the same after Undo and Redo.

```sh
npm run test:chooser -- --full --existing --paint --history --late-alpha --repeat --memory
npm run test:chooser -- --full --existing --paint --history --late-alpha --repeat --memory --no-list-worker --no-restore-worker
npm run test:chooser -- --full --existing --paint --history --late-alpha --repeat --memory --no-workers
npm run test:chooser -- --full --existing --paint --history --late-alpha --repeat --no-workers
```

The phase columns show median sampled peak anonymous memory in MiB across attempts that reached that phase. A sample taken before a crash can miss the true peak. The total is the median kernel peak for the entire container, including file cache. The last command skips sampling and still checks reads and draws.

| Build and case | Finished | List 3 | Restore 3 | Save 3 | Undo | Save after Undo | Redo | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Previous, workers available | 3/3 | 1157 | 1041 | 901 | 1030 | 899 | 1031 | 1468 |
| Updated, workers available | 3/3 | 905 | 1037 | 892 | 1027 | 897 | 1029 | 1314 |
| Previous, recovery workers blocked | 2/3 | 1132 | 1422 | 1124 | 1266 | 1218 | 1211 | 1536 |
| Updated, recovery workers blocked | 3/3 | 1222 | 1295 | 1038 | 1168 | 1014 | 1145 | 1536 |
| Previous, Worker API absent | 1/3 | 1166 | 1433 | 1004 | 1262 | 1277 | 1482 | 1536 |
| Updated, Worker API absent | 3/3 | 1025 | 1359 | 1200 | 1203 | 922 | 1187 | 1536 |
| Previous, API absent, unsampled | 2/3 | — | — | — | — | — | — | 1536 |
| Updated, API absent, unsampled | 3/3 | — | — | — | — | — | — | 1536 |

With workers, releasing the listing worker after each large record cut the third list by 252 MiB. Without workers, sequential PNG encoding reduced the median Save after Undo by 355 MiB, but the third Save rose by 196 MiB. The direct reader still loads each older record on the page. Its third list rose by 90 MiB with only the recovery workers blocked. Both builds used that same direct reader, so treat differences in this control as run-to-run variation. Process termination remains a risk.

## Third Restore and first Undo in recovery workers

**26 December 2026.** On `591d7f53`, Chromium previously lost one third Restore and one first Undo in three unsampled sessions with five rapid clicks. In fresh comparisons the same build completed all three. Every sampled and unsampled burst on that build reached the 1536 MiB container limit. With the new workers (service worker `e83ed3f1d708`), all six bursts completed at total peaks of 1452 to 1471 MiB. Neither build recorded a kernel kill in these repeats. The earlier crashes remain a release risk.

Run each command three times in a fresh offline Linux container with two CPUs and no extra swap. Use 1536 MiB for the first two commands and 2048 MiB for the third. The fixture has three 4000 × 4000 projects with binary masks. Every run checks five project downloads and five viewport draws.

```bash
npm run test:chooser -- --full --existing --paint --history --late-alpha --repeat
npm run test:chooser -- --full --existing --paint --history --late-alpha --repeat --memory
npm run test:chooser -- --full --existing --paint --history --late-alpha --direct --wide-rgb --memory
```

The phase columns show median sampled anonymous memory in MiB across three runs. The last column shows the median whole-container peak, including file cache. Sampling can miss short spikes.

| Input and build | Third list | Third Restore | Third Save | First Undo | Save after Undo | Redo | Last Save | Total peak |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Five clicks, `591d7f53` | 1159 | 1240 | 1216 | 1356 | 1008 | 1142 | 979 | 1536 |
| Five clicks, recovery workers | 1173 | 1035 | 894 | 1024 | 895 | 1021 | 889 | 1455 |
| Full RGB, `591d7f53` | 1197 | 1264 | 1135 | 1278 | 1128 | 1147 | 983 | 1648 |
| Full RGB, recovery workers | 1180 | 1045 | 898 | 1032 | 897 | 1034 | 905 | 1477 |

The third list increased by 14 MiB in sampled bursts and now takes more anonymous memory than the following Restore. The selected project no longer brings the large PNG strings into the page when the worker succeeds. The existing Save worker remains in use. These results cover eligible synthetic images. Check [draft #36](https://github.com/900Labs/900Image/pull/36) for longer sessions, tighter limits and additional controls.

## Save after Undo in a worker

**26 December 2026.** We repeated the nine 1536 MiB cases below on `ed516d93`. Five completed. Chromium lost Redo twice without sampling, once with sampling and once after five recovery clicks. The earlier series completed eight of nine. Use the same input and record each failure. A passing run alone gives little evidence about reliability under this limit.

The earlier build `591d7f53` (service worker `e558b6c2c696`) moved bitmap encoding and JSON assembly into a short-lived worker for eligible manual saves. The page receives the finished file. In Chromium 151 and WebKit 26.5, a separate 3000 × 3000 test compared the decoded download to ordinary PNGs of the live paint and mask at capture. Both surfaces included partial opacity. Every byte matched on both engines. Installed Chrome 159 also completed five worker downloads at 4000 × 4000 with the fourth reply held while the test tried Save and history commands.

```bash
npm run test:chooser -- --check-reads --existing --history --late-alpha --direct --paint --expect-save-worker --hold-save
npm run test:chooser -- --full --existing --history --late-alpha --paint --repeat --memory --save-retention --expect-save-worker
```

The first command verifies that one worker per Save receives both bitmaps, returns a JSON Blob and terminates. The second runs separately in an isolated Linux container. Repeat it with `--persistent` for a disk-backed profile. Omit `--expect-save-worker` on the earlier build. Compare anonymous memory immediately after the Undo draw with the reading after the fourth download has been verified and removed. The reader's backing storage overlaps the container measurement. Do not add them. Neither measurement forces collection.

Keep those diagnostics separate from ordinary runs. The stress test waits for each download without holding the Save worker. It checks all five files, viewport draws and recovery reads. The total container peak includes file cache. A low reading after Save can still hide a large temporary allocation during encoding or reconstruction.

## Mask reconstruction after Save

**26 December 2026.** The selected build in this earlier comparison (`ed516d93`, worker `9410b8b8135f`) stages one large mask before reading the current document or allocating new paint. This changes when the editor needs memory. A 4000 × 4000 RGBA mask still requires 64,000,000 bytes, and now overlaps the outgoing reads. Any additional masks wait until their layers are restored. The manual Save writer and the 80 MiB project limit are unchanged.

**Recovery from a failed Redo.** Run the `--retry-redo` check above with `--noise-rgb` and again with `--wide-rgb`. On each 2048 × 2048 project we refused the first mask allocation, interrupted a paint upload on the next attempt, then simulated a mask context reporting loss after upload. The first failure made no outgoing pixel reads and allocated no new paint. The other failures released both temporary canvases. We verified a new alert, both history controls and a matching download each time. The fourth Redo succeeded without reloading. All eight downloads per session matched. The test injects the reported loss and does not reproduce an actual GPU failure.

**Process termination remains open.** We compared two builds with the same mask order and context checks. The experiment at `9a029d57` (worker `69337f175599`) detached more temporary paint and mask buffers during navigation. The selected build keeps the transfer policy of `ec7b3a1e` (worker `0654eb112c37`). Only project Undo can shrink fresh mask buffers in place. Both builds still release unused compact paint after a successful switch.

Each run used a fresh offline Chromium container with 1536 MiB, two CPUs and no swap. We used the older database and three distinct 4000 × 4000 projects with constant blue and late transparency. A pass required a viewport draw and matching download after each Restore, Undo and Redo, plus zero kernel kills. Each cell lists three attempts in order.

| Recovery action | Extra transfers | Selected build |
| --- | --- | --- |
| One immediate click, sampled | Pass, pass, pass | Pass, pass, pass |
| Five immediate clicks, sampled | Redo crash, pass, Redo crash | Pass, Redo crash, pass |
| One immediate click, sampling off | Final Save crash, pass, Redo crash | Pass, pass, pass |

The sampled bursts failed at 1489 and 1513 MiB with extra transfers and 1517 MiB on the selected build. Each failure followed four verified downloads. Seven of the eight passing sessions on the selected build reached the total container limit. Among the three sampled single clicks, the median peak from Save after Undo through Redo fell from 1489 MiB with extra transfers to 1201 MiB on the selected build. The earlier build also lost a sampled burst during Undo. These small sets cannot establish a crash rate. The editor can handle reported canvas failures only while the browser process is running.

**Full-range RGB.** Three sessions per build used `--wide-rgb` and `--direct` at 2048 MiB with the same older database and late transparency. All 45 downloads matched. Values are median sampled anonymous memory in MiB across the whole container, including the browser, renderer and test runner.

| Phase | Before this sprint | Extra transfers | Selected build |
| --- | ---: | ---: | ---: |
| Save after Undo | 1218 | 1321 | 1231 |
| Verify that download | 1212 | 1260 | 1218 |
| Redo | 1489 | 1537 | 1496 |
| Save after Redo | 965 | 1188 | 971 |
| Highest sample per session from Save after Undo through Redo | 1489 | 1537 | 1496 |

The individual interval peaks were 1489, 1209 and 1492 MiB before this sprint, 1432, 1537 and 1549 MiB with extra transfers, and 1496, 1204 and 1547 MiB on the selected build. Removing the extra transfers lowered the median by 41 MiB in this comparison. The selected build still measured 7 MiB above the original median.

**Why we dropped the extra transfers.** A separate desktop probe counted 249 fresh buffers totalling 127,488,000 input bytes detached on Redo with extra transfers. It kept the 2,000,000 bytes of packed mask data, the final 512,000-byte RGBA strip and independent compact paint. All 20 downloads matched across the earlier build, the experiment and two controls with transfer unavailable or rejected. Detachment alone did not predict lower process memory.

**Where the peak moved.** In separate 2048 MiB burst diagnostics on the original fixture, the earlier build went from 951 MiB before Redo to 1222 MiB during the final mask write. With extra transfers, the early mask write took the sample from 1250 to 1313 MiB. Paint reconstruction then took it to 1527 MiB. The total increase was similar. One instrumented immediate run with extra transfers started Redo at 1830 MiB and crashed at 2024 MiB. Its repeat started at 964 MiB and passed at 1241 MiB. Immediate controls passed at 1211 MiB before the sprint and 1212 MiB on the selected build. Check memory retained from the third Restore and Save before attributing the peak to mask reconstruction.

## Redo memory and Undo speed

**26 December 2026.** A rejected mask allocation during Redo previously replaced the editor with a reload screen. The editor now keeps the open project and both history stacks available when it cannot read the current pixels or prepare replacement canvases. It reports the failure in the selected language. If the operating system terminates the browser process, the editor cannot run that handler.

The earlier `--retry-redo` check failed one mask allocation after the first Undo. Chromium must show an alert, leave both history controls enabled and download an exact copy of the unchanged project. A second Redo must work without reloading. We verified all six downloads on both the full-range and noise fixtures at 2048 × 2048. The earlier build reached the reload screen after four downloads in the same full-range experiment.

The earlier draft is `43d08c3b` (worker `cb69aece44ca`). Worker `ba37ed6bd65f` includes the memory and speed changes. Worker `0654eb112c37` also handles recoverable errors. Each ordinary run restores three projects from an older database and compares a fresh download after each Restore, Undo and Redo. Only the save timestamp may differ.

### Time through the viewport draw

We alternated `43d08c3b` and `0654eb112c37` three times in desktop Chromium with `--full --existing --history --paint --direct --late-alpha --vary-rgb`. A separate timing probe recorded browser timestamps from the first Undo pixel read through the queued viewport draw. It excluded button dispatch and the next Save. No forced collection or container sampler ran in these sessions. All 30 files matched.

| Undo interval in ms | Earlier median | Updated median |
| --- | ---: | ---: |
| Read and compact outgoing paint | 126 | 94 |
| Read and compact outgoing mask | 128 | 53 |
| Reconstruct paint | 168 | 81 |
| Reconstruct mask | 130 | 30 |
| First read through viewport draw | 617 | 336 |

The three complete intervals were 598, 619 and 617 ms before and 336, 342 and 318 ms after. Each row has its own median. The editor now selects a loop once per color channel and restores binary mask pixels with whole RGBA writes. These timings apply to the masked 32-value fixture on this desktop.

### How much history stays in memory

The full-range fixture has pseudorandom red and green values and a repeating blue ramp. For every opaque strip the editor verifies the complete pattern before storing one cycle. In two 4000 × 4000 history entries this replaces 248 arrays of 128,000 blue bytes with 248 arrays of 256 bytes. That saves 31,680,512 bytes. The two partially transparent strips retain RGBA. The noise control uses a third pseudorandom byte and has no such saving.

The separate `--heap` runs on `43d08c3b` and `0654eb112c37` forced collection after each phase. We compared the reader's backing storage in decimal MB after each history action and its Save, before and after that collection. This includes external strings and ArrayBuffers. Native canvas surfaces and the browser's own download memory are outside these counters. All 20 downloads matched.

| Fixture and phase | Before collection, earlier → updated | After collection, earlier → updated |
| --- | ---: | ---: |
| Full range, Undo and Save | 214.72 → 181.10 | 100.87 → 69.20 |
| Full range, Redo and Save | 173.24 → 244.58 | 100.87 → 69.20 |
| Noise, Undo and Save | 181.45 → 181.04 | 81.88 → 81.88 |
| Noise, Redo and Save | 151.08 → 232.91 | 81.88 → 81.88 |

Both pre-collection readings after the final Save rose. The amount of retained history alone cannot predict a browser crash. The editor keeps live pixels and both stacks intact until it has staged the replacement. It then releases compact paint buffers that neither stack references, including after Redo. A rejected transfer leaves cleanup to the browser.

### Constrained browser comparison

These are Linux ARM64 Chromium runs in fresh Playwright 1.62.0 containers with two CPUs, no network, no swap and 256 MiB of shared memory. The three projects each use 4000 × 4000 paint and a mask. We used one immediate click, late paint transparency and the unchanged five-download check. We counted a kernel kill as a failure even if files matched. Values are median sampled anonymous memory across the container in MiB for completed sessions. Sampling every 25 ms and at phase boundaries can miss short spikes.

We first compared the earlier draft with the memory changes before adding the recoverable error handler. We ran five constant-blue sessions per build at 1536 MiB and three alternating full-range pairs at 2048 MiB. The earlier draft lost one Redo at 1,514 MiB after four matching downloads. Four of the five completed constant-blue sessions with the new memory changes reached the total container cap, which also includes file cache.

| Fixture and worker | Completed | Save 3 | Save 3 through Undo | Save after Undo | Redo | Final Save | Save 3 through final check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Constant, `cb69aece44ca` | 4/5 | 1,064 | 1,245 | 1,005 | 1,264 | 1,008 | 1,320 |
| Constant, `ba37ed6bd65f` | 5/5 | 1,052 | 1,060 | 971 | 1,188 | 944 | 1,188 |
| Full range, `cb69aece44ca` | 3/3 | 1,058 | 1,267 | 1,291 | 1,004 | 1,032 | 1,348 |
| Full range, `ba37ed6bd65f` | 3/3 | 1,055 | 1,318 | 1,012 | 1,221 | 970 | 1,430 |

The full-range Save after Undo fell by 279 MiB in that comparison. Redo rose by 217 MiB and the full window rose by 82 MiB. The smaller 48 KiB download buffer creates more Blob parts than 256 KiB. Median time from Save to the download event after Undo rose from 1,190 to 1,255 ms on full range and from 1,211 to 2,035 ms on constant blue. Times include browser scheduling and varied with the machine's other work. The PNG split threshold stays at 256 KiB.

### Final checks with the retry handler

On `0654eb112c37`, four of five immediate-click constant-blue sessions finished at 1536 MiB. All four reached the container cap and completed Redo. One more run was killed during Undo at a sampled 1,517 MiB after three matching downloads. These results leave the low-memory problem open.

| Fixture | Completed | Save 3 | Save 3 through Undo | Save after Undo | Redo | Final Save | Save 3 through final check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Constant at 1536 MiB | 4/5 | 1,091 | 1,234 | 967 | 1,187 | 988 | 1,344 |
| Full range at 2048 MiB | 3/3 | 1,046 | 1,273 | 1,292 | 1,226 | 977 | 1,521 |

Separate 1536 MiB checks of the 32-value and full-range fixtures completed all ten downloads with no kills. Both reached the total container limit. Their sampled peaks during Redo were 1,225 and 1,490 MiB respectively.

The final runs followed the alternating comparison. All 15 full-range files matched with zero kernel kills. The median Save after Undo was almost the same as the earlier control at 1,291 MiB. The Redo median was higher. The measurements show a reduction in retained history and faster desktop Undo. They do not establish lower peak memory throughout the workflow. The next comparison needs to separate memory left by the preceding download from the two projects' canvases during the switch.

### Other versions tested

We excluded the following experiments from the final comparison. They used separate browser sessions.

- Reusing fresh mask readbacks during Redo lost two of three immediate-click sessions at 1536 MiB, one on Undo and one on Redo. Releasing fresh opaque paint as well and changing the channel loops lost one Redo and one third Restore in three sessions.
- With all the color and mask optimizations, early transfers on Redo still lost two of five 1536 MiB sessions. The sampled peaks at failure were 1,509 MiB on Undo and 1,516 MiB on Redo. The separate desktop backing reading after Redo and Save looked better at 145.18 MB before collection on the full-range fixture.
- Larger 2 MiB download pieces yielded 1,662 and 1,347 MiB during the full-range Save after Undo at 2048 MiB. Two controls measured 1,354 and 980 MiB. One separate 1536 MiB session crashed on Redo with the larger pieces. The smaller 48 KiB pilot with optimized channel loops measured 911 and 1,485 MiB in that Save. Each version kept the same JSON file and size checks.

## Undo and the following Save

**26 December 2026.** This comparison uses the previous draft at `d05623fd` (worker `3ca798ccf13b`) and the updated build (worker `cb69aece44ca`). Both restore the same three 4000 × 4000 projects with masks from an older database. After each Restore, Undo and Redo, the test waits for a viewport draw and compares a new download with the original project. Only the save timestamp may differ.

### Which bytes can be released

The editor keeps the original document intact while staging its replacement. It preserves translucent strips in RGBA, including hidden colors. Once Undo succeeds, the editor checks both history stacks before releasing any compact paint from the consumed snapshot. Shared strips remain available. This needs no change to the project file or the logical Undo limit.

The original varying RGB fixture spans 32 blue values in each opaque strip. Storing offsets from the smallest value takes five bits per pixel for blue. Red and green still use eight bits each. Across two history entries with 124 opaque strips of 128,000 pixels each, the saving is 11,904,000 bytes. The separate `--wide-rgb` fixture spans 0 through 255 in every channel. Both builds in this earlier comparison kept all three bytes per opaque pixel.

### Desktop Chromium backing storage

We ran each combination once with `--heap` and matched all 30 downloads. The table shows reader backing storage in decimal MB after Undo and its following Save. This includes ArrayBuffers and external strings. It excludes native canvases. The test forces collection after each phase, so the first two columns also reflect earlier collections.

| Opaque paint | Before collection, previous | Before collection, updated | After collection, previous | After collection, updated |
|---|---:|---:|---:|---:|
| Constant blue | 211.45 | 179.72 | 69.11 | 69.11 |
| 32 blue values | 261.65 | 202.68 | 100.85 | 88.95 |
| Full range in all channels | 262.51 | 214.72 | 100.87 | 100.87 |

The post-collection amounts were the same to two decimal places after the third Save and after Redo and Save. Only the 32-value case kept less history. These readings cannot establish a peak or a safe memory limit.

A separate Chromium diagnostic tracked transfers while checking five downloads with each RGB fixture. In each full-size Undo, the editor shrank 64,000,000 bytes of fresh mask readbacks to 2,000,000 bytes. After the swap, it released 41,664,000 bytes of unshared compact paint on the 32-value fixture and 47,616,000 on the full-range fixture. These are cumulative bytes across strips. The buffers need not have been live simultaneously.

The same probe matched another 22 downloads with smaller graded masks, missing and rejected transfers, and two Undo and Redo steps on binary masks. Unit tests cover shared prefixes, views into larger buffers and retry after staging fails.

### Constrained Chromium runs

```bash
npm run test:chooser -- --full --memory --existing --paint --history --late-alpha
npm run test:chooser -- --full --memory --existing --paint --history --late-alpha --direct
npm run test:chooser -- --full --memory --existing --paint --history --late-alpha --direct --vary-rgb
npm run test:chooser -- --full --memory --existing --paint --history --late-alpha --direct --wide-rgb
```

Each session used a [fresh isolated Chromium container](#matched-whole-container-checks) with two CPUs, no swap and 256 MiB of shared memory. The ordinary Playwright click waits for the button to be ready. The immediate click runs in the page. Both reopen the same recovery list. Each list must read three records and each Restore must read one. The two RGB variants use the same mask and final translucent paint pixel. Replace `--memory` with `--heap` for the separate desktop check above.

All memory values below are MiB. Each column gives the median of the session peaks **among completed sessions only**. Sessions are independent and run sequentially. Samples cover anonymous memory across the container every 25 ms and at phase boundaries without forcing collection. The third Save through Undo includes download verification and the viewport draw. The next Save is the first download after Undo. The last column also includes Redo, the final Save and verification. Each window uses the highest sample in that session before taking the median. Short spikes can fall between samples.

| Paint and click | Limit | Build | Completed | Save 3 | Undo | Save 3 through Undo | Next Save | Redo | Save 3 through final check |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| Constant blue, ordinary click | 1536 | Previous | 2/3 | 1,181 | 1,381 | 1,381 | 1,018 | 1,237 | 1,381 |
| Constant blue, ordinary click | 1536 | Updated | 3/3 | 1,134 | 1,352 | 1,352 | 937 | 1,206 | 1,352 |
| Constant blue, immediate | 1536 | Previous | 1/2 | 1,196 | 1,405 | 1,405 | 937 | 1,207 | 1,405 |
| Constant blue, immediate | 1536 | Updated | 3/3 | 974 | 1,247 | 1,247 | 1,231 | 1,205 | 1,351 |
| 32 blue values, immediate | 1536 | Previous | 2/3 | 1,079 | 1,007 | 1,079 | 1,021 | 1,128 | 1,167 |
| 32 blue values, immediate | 1536 | Updated | 3/3 | 1,047 | 998 | 1,047 | 937 | 1,211 | 1,217 |
| 32 blue values, immediate | 2048 | Previous | 3/3 | 1,176 | 998 | 1,176 | 1,028 | 1,257 | 1,257 |
| 32 blue values, immediate | 2048 | Updated | 3/3 | 1,034 | 986 | 1,209 | 938 | 1,214 | 1,214 |
| Full range, immediate | 2048 | Previous | 3/3 | 1,012 | 1,265 | 1,265 | 1,045 | 1,261 | 1,297 |
| Full range, immediate | 2048 | Updated | 3/3 | 988 | 1,262 | 1,262 | 1,283 | 976 | 1,305 |

At **1536 MiB**, three of eight previous attempts failed. Undo crashed on the immediate-click constant-blue and 32-value fixtures after three matching downloads, at 1,518 and 1,514 MiB respectively. Redo crashed after four matching downloads on the ordinary-click fixture at 1,517 MiB. The kernel reported four kills across those three failed sessions. The previous build matched 35 of 40 planned downloads.

The updated build completed nine primary attempts at 1536 MiB with all 45 files matching and zero kills. Both builds reached the total container limit seven times. That total includes file caches and earlier setup work. The updated build had one additional immediate-click constant-blue session. Its median next Save in that group was 1,231 MiB, above the single previous completion at 937 MiB. The small samples and missing later phases of failed sessions limit comparisons.

At **2048 MiB**, the 32-value fixture's median next Save fell from 1,028 to 938 MiB. The median for the full window from Save three through Undo rose from 1,176 to 1,209 MiB, even though the medians for the individual Save and Undo phases fell. The highest phase differed across sessions.

The full-range fixture showed a different tradeoff at 2048 MiB. Its next Save rose from 1,045 to 1,283 MiB, even though the desktop test showed 47.8 MB less backing storage after that Save. Redo fell from 1,261 to 976 MiB. All six full-range sessions completed, with similar medians across the longer window.

**The crash remains open.** Two further 1536 MiB runs repeated the immediate-click constant-blue workflow on the updated build. Both completed Undo and the following Save. The first completed Redo. The second reached 1,393 MiB while verifying the fourth download and crashed during Redo at 1,515 MiB with one kernel kill. Including these repeats, that workflow completed four of five sessions with 24 matching downloads out of 25 planned. The extra runs are separate from the table.

### Timing the switch

One extra run per build with 32 blue values at 2048 MiB marked the canvas operations during Undo. The highest sample while writing the incoming mask was 1,304 MiB previously and 999 MiB on the updated build. The subsequent viewport draw reached 1,305 and 914 MiB respectively. Creating the thumbnail took less than one millisecond each time. No sample fell in either thumbnail interval, so this trace cannot isolate its allocation cost.

Packing colors also takes time. In the sampled Linux pair, writing paint to the replacement canvas took 48 ms previously and 650 ms on the updated build. We then alternated three pairs on desktop Chromium without the process or memory samplers. All 30 downloads matched. The median time to capture paint rose from 70 to 126 ms, and the median time to reconstruct it rose from 54 to 171 ms. From the first paint read through the viewport draw the median rose from 442 to 615 ms. These timings apply to the 16 MP fixture with 32 blue values.

### Alternatives tested

One prototype also released fresh opaque paint readbacks during capture. It lowered the wide RGB desktop reading before collection to 177.01 MB. At 1536 MiB it still crashed once during Undo in eight sessions. At 2048 MiB its median peak from Save three through Undo for 32 blue values rose to 1,629 MiB, the next Save to 1,342 MiB and Redo to 1,556 MiB. On full-range RGB, the next Save reached a median of 1,291 MiB and Redo 1,540 MiB. This build was dropped.

Another prototype added a frequent-read hint to the temporary canvas used to composite large masked layers. At 1536 MiB it lost one session on Undo and another on Redo. The editor keeps the previous canvas settings.

## From the third Save through Undo

**25 December 2026.** When Undo crosses a large project switch, supported browsers can release temporary mask buffers as soon as the editor packs each strip. Opaque paint strips store any constant color channel once. The 80 MiB file limit, on-disk JSON, autosave format and logical Undo budget are unchanged.

```bash
npm run test:chooser -- --full --memory --existing --paint --history --direct --late-alpha
npm run test:chooser -- --full --memory --existing --paint --history --direct --late-alpha --vary-rgb
```

We compared `ff704114` (worker `8bbcbc550d73`) with worker `3ca798ccf13b`. Both ran the same three masked 4000 × 4000 projects on an older database, with one immediate click to reopen each list. The reader waited for each download, compared its hash with the original except for the timestamp and deleted the test file. Undo and Redo each had to restore the expected project and produce another matching download. All five steps required a viewport draw.

### What stayed in history

Replace `--memory` with `--heap` in the commands above. In desktop Chromium, each build ran once with each fixture. All 20 downloads matched. Values below are reader backing storage in decimal MB after forcing collection. This includes external strings and ArrayBuffers and excludes native canvases.

| Paint | Build | After Save 3 | After Undo and Save | After Redo and Save |
|---|---|---:|---:|---:|
| Constant blue in opaque strips | Previous | 100.85 | 100.85 | 100.85 |
| Constant blue in opaque strips | Updated | 69.11 | 69.11 | 69.11 |
| All three channels vary | Previous | 100.85 | 100.85 | 100.85 |
| All three channels vary | Updated | 100.85 | 100.85 | 100.85 |

Each of the two prior projects has 124 opaque strips of 128,000 pixels and one final strip with transparency. Omitting repeated blue values saves 31,744,000 bytes across both histories. The final strip still keeps all four channels. The same saving applies to any one constant channel. Fully varying photos get no such reduction.

The same counter **before** collection after Undo and its following Save was higher in the updated session. It rose from 172.37 to 211.47 MB for constant blue and from 172.38 to 261.65 MB for varying RGB. These are individual observations in sessions with earlier forced collections. Use the separate peak measurements below to judge pressure while working.

### Releasing temporary mask pixels

A separate desktop Chromium check tracked only buffers from fresh full-width canvas reads. During Undo, 125 mask readbacks holding 64,000,000 bytes were detached one strip at a time and produced 2,000,000 packed bytes. The browser may copy data while shrinking a buffer. The 64 MB describes cumulative input. It cannot establish the peak reduction. Paint and Redo used no transfers. The full-size run, three graded-mask tests with normal, unavailable or rejected transfer, and a binary-mask run matched all 27 downloads.

In a separate pair of 2048 MiB Linux runs we marked the first paint and mask reads, creation of the incoming canvases, release of the outgoing canvases and the viewport draw. Both runs matched all five downloads. The highest 5 ms Undo sample in each was between setting the new mask height and starting to release the outgoing canvases. This includes mask reconstruction and thumbnail work. The sample fell from 1,000 to 954 MiB.

A 40 ms process sampler in those runs used Chromium process IDs and the sum of private clean and dirty resident pages. At the highest container sample from the Undo click until the project was ready, the renderer used 613 MiB before and 556 MiB after. The browser process used 233 and 232 MiB. The readings are approximate, the scans take time and these two runs do not establish the cause of the peak.

### Prototypes

Reusing every fresh paint and mask readback during Undo and Redo raised the two 2048 MiB Redo samples to 1,610 and 1,556 MiB. A separate prototype prepared each large PNG for download immediately and also compacted constant channels. At 1536 MiB it matched all 15 files. At 2048 MiB its median peak from Save through Undo rose from 1,260 to 1,397 MiB on the original projects and from 1,121 to 1,285 MiB with all three channels varying. Adding the mask-only transfer to that version gave 1,245 and 1,404 MiB on the original projects. The selected build keeps the previous Save writer.

### Peak memory without forced collection

We used [fresh isolated Chromium containers](#matched-whole-container-checks) and sampled anonymous memory every 25 ms. The window for each run is the highest sample from clicking Save on the third restored project through verification and the Undo viewport draw. It ends before saving the previous project. The kernel peak includes earlier stages, other processes in the container and file caches. Short spikes can fall between samples.

At **1536 MiB** on the original projects, all six sessions completed Undo. The previous window peaks were 1,253, 1,452 and 1,299 MiB. The updated peaks were 1,073, 1,192 and 1,405 MiB. The median fell from 1,299 to 1,192 MiB. The third Save alone rose from 1,018 to 1,073 MiB. One previous session crashed in the next Save, with a kernel kill after three verified downloads. The previous build matched 13 downloads and the updated build matched all 15 with zero kills.

Both builds reached the container limit twice. The Save after Undo reached 938, 1,255 and 1,015 MiB on the updated build. The two completed previous attempts measured 919 and 881 MiB, and the failed attempt reached 1,512 MiB before the crash. These small samples leave limited room for additional work.

At **2048 MiB** we ran three sessions per build and fixture. All 60 downloads matched and no kernel kills were recorded. Values are medians in MiB. The window column uses each run’s maximum before taking the median. The final column includes the full session.

| Paint | Build | Save 3 | Verify | Undo | Save through Undo | Next Save | Redo | Kernel peak |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Constant blue | Previous | 1,041 | 975 | 1,260 | 1,260 | 922 | 1,151 | 1,648 |
| Constant blue | Updated | 1,047 | 940 | 972 | 1,047 | 956 | 1,211 | 1,622 |
| Varying RGB | Previous | 1,097 | 942 | 1,008 | 1,121 | 999 | 1,257 | 1,573 |
| Varying RGB | Updated | 1,083 | 1,016 | 1,289 | 1,289 | 1,309 | 1,023 | 1,605 |

**The result depends on the image.** On the original fixture the window ranged from 1,083 to 1,297 MiB before and 1,043 to 1,411 MiB after. With all channels varying, it ranged from 1,097 to 1,307 MiB before and 1,236 to 1,301 MiB after. The varying RGB median rose 168 MiB and the next Save rose 310 MiB. In a single additional varying RGB pair at 1536 MiB, the window rose from 1,075 to 1,294 MiB. Both sessions reached the cap with all ten downloads intact and no kills.

Across these comparisons the updated build matched 50 files in ten sessions with no kills. The previous build matched 48 files in nine complete sessions and one interrupted session. The session counts are small and individual results overlap. The original fixture favors constant-channel storage. Keep the higher varying RGB readings open for investigation, including the Save after Undo. These measurements do not establish a safe device limit.

### A normal browser click still reproduced the crash

We ran five additional sessions at 1536 MiB on `4fe1a3f2`. These used the original projects and the same production bundle as the comparison above. **All five reached the cap.** The session with a normal Playwright click on the older database crashed during Undo after three matching downloads. The kernel recorded one kill. Save three reached 1,466 MiB, verification reached 1,403 MiB and the incomplete Undo reached 1,517 MiB. To reproduce that click, omit both `--direct` and `--repeat`.

```bash
npm run test:chooser -- --full --memory --existing --paint --history --late-alpha
```

The other four sessions matched all 20 downloads with no kills. They used five immediate clicks, a single immediate click without sampling, a disk-backed profile and an indexed database. The failure shows why a successful download or a set of passing immediate-click checks cannot establish that Undo will finish.

## Single-click recovery and Save memory

**25 December 2026.** The updated build reuses one buffer per large PNG during Load and Restore, and one 256 KiB buffer per large project download on browsers with `TextEncoder.encodeInto`. Each Blob takes a copy before the next chunk overwrites the buffer. The decoder reserves 192 KiB plus three bytes for an unpadded final chunk with carried characters. These sizes describe temporary conversion buffers only. Project strings, Blobs, canvases, database reads and Undo history can all consume additional memory.

### One immediate request at 1536 MiB

We used the [isolated Chromium setup](#matched-whole-container-checks) with three 4000 × 4000 masked projects. The reader opened an older database without the listing index. The test finished downloading, hashing and deleting each test file before reopening the list. `--direct` dispatches a single click inside the page for each reopening. A Playwright click also waits for actionability. These paths can differ in timing. Each listing still read three records and each Restore read only the chosen record.

```bash
npm run test:chooser -- --full --memory --existing --paint --history --direct --late-alpha
```

The previous draft (`26a90b4f`, worker `4cf4fef720e6`) also failed in two disposable single-click replays made by shortening the five-click loop. One crashed during Restore three and the other crashed on Undo after all three downloads matched. A successful Restore alone would miss the second failure.

With the same single-click script, **both builds finished two of three sessions**. All six sessions hit the 1536 MiB limit. The previous draft failed once during Restore three after two matching downloads. The updated build (worker `8bbcbc550d73`) completed Restore three every time but failed once on Undo after three matching downloads. Each failure recorded one kernel kill. Each completed session matched all five downloads through Redo. The median sampled switch peak rose from 1,375 to 1,467 MiB. The failed Restore is a partial measurement. The test does not establish improved reliability at this limit.

Five additional sessions on the updated build matched all 25 downloads with zero kills. One used five immediate clicks, one used normal Playwright clicks, one removed memory sampling, one used a disk-backed profile and one used an indexed database. Each reached the cap.

In a separate diagnostic we skipped only Save two and accepted the unsaved-project confirmation. Both completed trials hit the cap, matched all four remaining downloads and recorded no kills. An earlier diagnostic timed out because the confirmation was unanswered. The extra confirmation changes timing. This comparison cannot isolate the cause of the crash.

### Ordinary clicks at 2048 MiB

The same two builds each ran `npm run test:chooser -- --full --memory --existing` three times in fresh temporary profiles without history navigation or queued draws. All 18 downloads matched with no kills. Values are medians in MiB. The [switch](#matched-runs-at-2048-mib) starts with verification of download two and ends after Restore three. The kernel peak includes the full session and file caches.

| Build | Save 2 | List 3 | Restore 3 | Switch | Save 3 | Kernel peak |
|---|---:|---:|---:|---:|---:|---:|
| Previous | 1,228 | 972 | 1,395 | 1,395 | 1,080 | 1,650 |
| Reused buffers | 987 | 1,197 | 1,252 | 1,252 | 1,087 | 1,593 |

The second Save and switch peaks fell in this sample. The list peak rose. Third Save readings were 1,080, 1,076 and 1,281 MiB before and 1,087, 1,222 and 869 MiB after. The [earlier 1,284 MiB median](#matched-memory-peaks) varied even on the unchanged previous build. These runs show no consistent reduction on the third Save. A 25 ms sampler can miss short spikes.

### Checks on individual changes

At 1536 MiB the decoder-only prototype reached Undo in three immediate-click trials and crashed there twice. Two Save-only trials and two combined prototype trials matched all five downloads with no kills. These exploratory runs preceded the final compatibility guard. The editor keeps the original string slice if the encoder is unavailable or reads only part of the text. An incomplete PNG decode falls back to the original data URL.

In desktop Chromium, the normal decoder and the `atob` fallback both matched the native image loader for paint and masks with varying transparency. The check covered plain sRGB, Display P3, rejected bitmap decoding and unavailable bitmap support. All 16 downloaded PNGs and their decoded pixels matched. The unrestricted bitmap control changed both Display P3 planes. CI exercises one immediate click at 2048 × 2048 without the container cap.

## Undo memory for large masks

**25 December 2026.** The development build keeps one bit per pixel for strips of a large black or white mask that contain only fully hidden and fully visible pixels. If a strip contains even one partially transparent pixel, it keeps one byte per pixel. The editor still keeps full RGBA when it cannot reconstruct every color channel exactly. This changes in-memory history only. The project format, download limit and Undo limits stay the same.

### Retained history

We compared the previous draft (`e832c7dd`, worker `a4737a30bcb2`) with worker `4cf4fef720e6`. Each desktop Chromium run restored three 4000 × 4000 projects with different opaque layers and binary masks, then used Undo and Redo. All 20 downloads matched across both builds and both database types. The table shows reader backing storage in decimal MB after forced collection, with one run per combination. This counter includes external strings and ArrayBuffers. It excludes the browser’s native canvas memory.

| Build, both database types | After first Restore | After second | After third | After Undo | After Redo |
|---|---:|---:|---:|---:|---:|
| Previous | 0.6 | 64.8 | 128.8 | 128.8 | 128.8 |
| Packed masks | 0.6 | 50.8 | 100.8 | 100.8 | 100.8 |

The two mask arrays together fell from 32 MB to 4 MB. The opaque paint arrays still used 96 MB. The saving depends on the artwork. A mask with partial opacity in every strip still needs one alpha byte per pixel.

**Capture time.** In a separate desktop Chromium comparison, we timed the turn that reads the outgoing pixels for Undo during the third Restore. Each build ran three times per fixture at 2048 × 2048 using `--history --profile-switch --paint --check-reads` with and without `--binary-mask`. Median time rose from 38.45 to 42.12 ms on graded masks and from 49.15 to 54.30 ms on binary masks. These timings include other work in the same JavaScript turn. All 72 downloads matched.

**Why keep capture after decoding?** We also tried capturing the outgoing project before decoding the incoming one. In one 2048 MiB comparison per case, the sampled switch peak fell from 1,281 to 1,144 MiB indexed and from 1,537 to 1,439 MiB with the repeated-click test, but rose from 1,288 to 1,548 MiB on the ordinary unindexed test. Early capture would also have to handle simultaneous imports and changes of layer selection. We kept the final edit check before reading the outgoing project. Regression tests cover rejected decoding, a new edit followed by Undo during import, a failed mask readback and a successful retry.

### Matched memory peaks

The [isolated preview setup](#matched-whole-container-checks) used identical measurement scripts from `e832c7dd`. Each row covers three 2048 MiB containers per build. The switch is the [highest sampled anonymous memory](#matched-runs-at-2048-mib) from verification of download two through Restore three. The kernel peak covers the whole session, including setup and file caches. Values are medians in MiB.

The two ordinary cases used `--full --memory` with or without `--existing`. The third case added `--history --paint --repeat --late-alpha` on the unindexed database. It includes a late translucent paint pixel, repeated clicks, queued viewport draws, Undo and Redo.

| Workload | Switch before | Switch after | Third Save before | Third Save after | Session before | Session after |
|---|---:|---:|---:|---:|---:|---:|
| Indexed | 1,271 | 1,129 | 1,099 | 1,072 | 1,551 | 1,409 |
| Unindexed | 1,277 | 1,261 | 954 | 1,284 | 1,586 | 1,593 |
| Unindexed with repeated clicks and history | 1,537 | 1,389 | 1,104 | 1,074 | 1,770 | 1,652 |

All 66 downloads matched. None of the 18 runs hit the cap or recorded a kernel kill. The median switch peak fell most on the indexed and repeated-click tests. The ordinary unindexed switch samples overlapped, ranging from 1,275 to 1,288 MiB before and 1,250 to 1,382 MiB after. In that case the median third Save peak rose 330 MiB and the median session peak rose 7 MiB. The individual third Save readings were 954, 1,307 and 952 MiB before and 1,291, 1,078 and 1,284 MiB after. Three runs per case cannot establish a consistent improvement across workloads.

### Older databases at 1536 MiB

We repeated the full history test with queued viewport draws, five-click bursts and a translucent last paint pixel. Both builds hit the cap in both profile types. In temporary profiles, **both builds crashed during the third Restore** after two matching downloads. The kernel recorded one kill in each run. Both disk-backed runs matched all five downloads with no kills. The sampled switch peak in those profiles rose from 987 to 1,321 MiB in this single pair.

Six additional runs on the packed build used three restores and downloads without Undo, Redo or queued viewport draws. We tested each database in a sampled temporary profile, an uninstrumented temporary profile and a sampled disk-backed profile. All 18 downloads matched with no kills. Four runs reached the cap.

The previous draft passed the harder temporary-profile check in an [earlier run](#what-stayed-live). Retain both results. A single pass cannot establish reliability under this limit. Smaller Undo arrays leave the existing document and incoming canvases live together during history capture. The kernel counters cannot identify the exact allocation behind a crash.

## Peak memory during the third restore

**25 December 2026.** The updated build closes each eligible bitmap as soon as the editor draws it. The largest improvement was in the peak across the entire session. During the shorter switch from download two through Restore three, the medians moved less and the ranges overlapped. Opening an older recovery list used less memory in these samples. Restoring the selected copy from that list sometimes used more.

### Matched runs at 2048 MiB

We compared the previous draft (`b27168dd`, worker `00049d735273`) with worker `a4737a30bcb2`. Both ran the same measurement scripts from `b27168dd` in the [isolated preview setup](#matched-whole-container-checks) with the reader clock paused. Each ran three times per database with fresh temporary profiles, three 4000 × 4000 masked projects and 213,294,560 embedded PNG characters per run.

All values are MiB. For each run, the **switch** value is the highest sampled anonymous memory across `verify-2`, `chooser-3` and `restore-3`. It includes download completion, hashing and file cleanup after the click and download event. The **session** value is the kernel peak for the whole container, including setup and file caches. It cannot identify when a peak occurred. Each column reports the median of three runs except the range and the cap count.

| Database | Build | Verify 2 | List 3 | Restore 3 | Switch | Switch range | Session | At cap |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Indexed | Previous | 915 | 915 | 1,205 | 1,205 | 1,183–1,396 | 1,964 | 1/3 |
| Indexed | Updated | 962 | 678 | 1,165 | 1,165 | 1,163–1,276 | 1,497 | 0/3 |
| Unindexed | Previous | 1,137 | 1,219 | 1,191 | 1,289 | 1,242–1,524 | 2,048 | 2/3 |
| Unindexed | Updated | 1,139 | 988 | 1,274 | 1,274 | 1,263–1,423 | 1,583 | 0/3 |

All 36 downloads matched with zero kernel kills. Starting the window earlier at the second Save click changes only the previous unindexed median, from 1,289 to 1,449 MiB. A 25 ms sampling interval can miss short spikes. The lower session peaks do not establish a consistent reduction during Restore itself.

### Pressure at 1536 MiB

Each build ran once per database in a sampled temporary profile, an uninstrumented temporary profile and a sampled disk-backed profile. All 36 downloads matched. All six previous runs reached the cap. The uninstrumented indexed run also recorded **one kernel kill** and failed the memory check. On the updated build, two of six runs reached the cap, both unindexed, and none recorded a kill.

The sampled switch peaks varied. Temporary profiles went from 1,217 to 1,263 MiB indexed and 1,290 to 1,278 MiB unindexed. Disk-backed profiles went from 1,014 to 976 MiB indexed and 1,107 to 1,218 MiB unindexed. Each comparison here is a single pair. Keep the low-memory issue open.

### What stayed live

In a separate desktop Chromium trace without forced collection, backing storage after verifying download two moved from 273 to 224 MB indexed and 246 to 223 MB unindexed. After Restore three the corresponding readings were 304 to 195 MB and 310 to 212 MB. These counters include ArrayBuffers and external strings. They exclude native image surfaces, and browser collection timing varies. With forced collection in separate runs, the updated reader retained about 128.75 MB after Restore three on both databases, consistent with the earlier Undo change.

Both updated traces showed a paint write and close followed by a mask write and close. Undo capture still read 32 million pixels in 250 full-width strips. The two graded-mask CI fixtures require both closes. A control run against the previous draft failed that assertion with zero closes.

**Viewport check.** The paused clock leaves queued frames pending. With `--full --paint --history --memory` at 2048 MiB, one pair per database advanced the clock after each Restore, Undo and Redo and confirmed a draw to the viewport. The sampled switch peak went from 1,223 to 1,156 MiB indexed and 1,602 to 1,262 MiB unindexed. Those four runs verified all 20 downloads with no kills. A fifth run on the updated build combined repeated requests with a translucent last pixel on the older database. All five downloads matched with no kill, but the switch peaked at 1,544 MiB. This tests queued draws after each action settles. It does not reproduce continuous device rendering.

**Viewport and history at 1536 MiB.** We repeated that fifth case on both builds with temporary and disk-backed profiles. Each pair used the same updated scripts with `--full --history --memory --existing --late-alpha --repeat --paint`, adding `--persistent` for the disk-backed pair. All four runs reached the cap. In the previous temporary profile, all three initial downloads matched before the tab crashed on Undo with one kernel kill. The other three runs matched all five downloads with no kills. The sampled switch peak rose from 1,320 to 1,401 MiB in temporary profiles and fell from 1,321 to 1,179 MiB in disk-backed profiles. Each is a single comparison.

**Color and fallback.** An unrestricted bitmap experiment changed 526,726 of 5,308,416 channel bytes on a generated 1152 × 1152 Display P3 image in Chromium. The updated native path checks for noninterlaced 8-bit RGBA with image data immediately after the header. Color profiles and other intervening chunks keep the previous loader. A separate Chromium Load and Save check compared the layer and mask PNGs with the previous image loader’s output across varying transparency. All four cases matched byte for byte, including plain sRGB, Display P3, rejected bitmap decoding and unavailable bitmap support. Only plain sRGB with successful decoding used and closed two bitmaps.

An alternative canvas setting for frequent mask reads reached 2,026 and 2,048 MiB across two pilot sessions. Combining it with the bitmap experiment offered no improvement over the bitmap pilot alone. The mask canvas settings, download code, Undo limits and storage format remain unchanged.

**Other checks.** Four full JPEG switching sessions and two simultaneous checkpoint runs passed in worker and fallback modes at 1536 MiB. The large WebKit PSD passed at 2560 MiB. Installed Chrome 159 preserved the RC2 project through an interrupted upgrade, offline restart, Restore and manual reload. These checks do not cover physical phones.

## Recovery lists and project switches on 25 December 2026

**Repeated requests.** This earlier comparison used the original translucent pixel. We compared main (`2e9d4291`, service worker `481214dc1911`) with the development build (`00049d735273`). In Chromium, three 2048 × 2048 projects with masks and a translucent last paint pixel held 73,323,032 embedded PNG characters. The existing database had no index. At each of two reopens, five clicks in the same JavaScript task read 15 projects on main and three on the development build. That reduced the PNG text read per burst from 366,615,160 to 73,323,032 characters. The counts measure how much text the editor reads. Browser memory is measured separately.

Opening the list once still read all three older records. Each Restore read only the chosen project. All five downloads matched on each build, including Undo and Redo. A separate storage test queued three calls during an active scan. They shared one new transaction and saw a replacement from another connection.

**Retained memory.** We ran `--full --history --heap` twice per build and database on desktop ARM64 Chromium. The table shows reader backing storage in decimal MB after forced collection. It includes ArrayBuffers and external strings. Native canvases and other processes are outside this counter. All 40 files matched after excluding only the save timestamp.

| Build, both database types | After first Restore | After second | After third | After Undo and Redo |
|---|---:|---:|---:|---:|
| Main | 0.59 | 80.75 | 160.75 | 160.75 |
| Development | 0.59 | 64.75 | 128.75 | 128.75 |

In this earlier comparison two opaque 4000 × 4000 layers in history used 96 MB of RGB data. Their masks used 32 MB before the [binary mask change](#undo-memory-for-large-masks). Logical Undo charges stay the same. In both builds, forced collection after each of the first three downloads released about 71 MB of backing storage. The lower retained amount does not establish a lower peak while opening or saving a project.

**Discarded experiment.** Reading older copies in a short-lived worker kept their image strings out of the editor’s JavaScript heap. At 1536 MiB, an uninstrumented older-database run crashed while opening the list and recorded one kernel kill. Two repeated JPEG sessions using the filter worker also recorded one kill apiece on that experimental build. We removed that experimental listing worker. The direct reader in that comparison kept the existing database version and validated each unindexed project in turn.

**Temporary canvas buffers.** A second experiment explicitly released discarded readbacks as it packed paint and masks. With the full preview configuration, median sampled memory during the third indexed Restore reached 1,691 MiB at a 2048 MiB limit. All four temporary-profile runs at 1536 MiB recorded kernel kills. Both disk-backed runs passed. A separate indexed run reached a kernel kill during Redo at 2048 MiB. The build retained after that comparison left temporary strips to the browser’s garbage collector.

### Matched whole-container checks

The comparison used Linux ARM64 Chromium, Playwright 1.62.0, two CPUs, 256 MiB of shared memory, no swap and no external network. Each run had a fresh container. We ran one at a time. Both builds used identical copies of the measurement scripts from `2e9d4291` and the same locked dependencies. To repeat the comparison, put each production `dist` in a separate directory alongside those scripts and `package.json`, with shared dependencies in the parent directory. Run `npm run test:chooser -- --full --memory` from each directory, then add `--existing`. Running from the checkout also loads the project’s Vite configuration and can change the test server’s memory use.

Each row covers three temporary profiles at 2048 MiB. The columns show median sampled peak anonymous memory across the container in MiB during the third list opening, Restore and Save. The last column counts runs where the cumulative kernel peak, including caches and setup, reached the cap at any point.

| Database | Build | List | Restore | Save | At cap |
|---|---|---:|---:|---:|---:|
| Indexed | Main | 726 | 1,174 | 1,262 | 2/3 |
| Indexed | Development | 903 | 1,199 | 1,396 | 3/3 |
| Existing | Main | 1,019 | 1,260 | 1,017 | 1/3 |
| Existing | Development | 1,039 | 1,287 | 991 | 2/3 |

All 36 files matched with zero kernel kills. The development build reached the limit more often, and both median third Restore peaks were higher. These small samples demonstrate no overall peak reduction. The [follow-up comparison](#peak-memory-during-the-third-restore) isolates the period from the second download through the next Restore.

At 1536 MiB we tested the development build with both databases in three configurations each. All 18 files matched, and every run reached the limit. The sampled temporary and disk-backed profiles passed. Without instrumentation, the indexed run passed but the older database recorded **one kernel kill**. That run failed the memory check. The counter alone cannot identify which process the kernel stopped. On main, the corresponding uninstrumented older-database run and a sampled indexed run both passed. Two control runs cannot establish the failure rate.

Three separate 2048 MiB history runs on `00049d735273` verified all 15 downloads after Restore, Undo and Redo with no kills. They covered both databases and a second older-database case with repeated clicks and late transparency. At 1536 MiB, four JPEG switching runs and two simultaneous checkpoint runs passed in the filter worker and fallback modes. The separate 4000 × 3990 WebKit PSD check passed at 2560 MiB.

Installed Chrome 159 also preserved the shipped RC2 project through an interrupted upgrade, offline restart, Restore and manual reload. Chromium and WebKit passed the desktop recovery and history checks. An earlier experimental build timed out once waiting for the shared project to appear. Three repeats per engine passed, and the cause remains unconfirmed.

## Save memory on 25 December 2026

**Decision at the time.** We kept the download code from `fb33e13e` (worker `481214dc1911`). Two experiments shortened the median Save time but showed higher sampled memory peaks in the indexed case. Both reached the 2048 MiB container limit in every run. The editor, recovery database and project format are unchanged.

### Three successive saves at 2048 MiB

Each run restored three different 4000 × 4000 projects with masks. We ran each combination three times, one container at a time, in temporary Chromium profiles on Linux ARM64. Each Playwright 1.62.0 container had two CPUs, 256 MiB of shared memory, no swap and no external network. The existing database had no metadata index.

The three Save columns show median sampled peak anonymous memory in MiB during the ordinary `save-N` window. The time column is the median across all nine clicks in that row. The last column counts runs where the cumulative kernel peak, including file caches and earlier stages, reached the cap.

| Database | JSON assembly | First Save | Second Save | Third Save | Save window (ms) | At cap |
|---|---|---:|---:|---:|---:|---:|
| Indexed | Current | 927 | 1,261 | 1,268 | 975 | 2/3 |
| Indexed | Direct slices | 976 | 1,426 | 1,313 | 854 | 3/3 |
| Indexed | Batches | 983 | 1,306 | 1,320 | 754 | 3/3 |
| Existing | Current | 1,033 | 1,305 | 1,454 | 1,069 | 1/3 |
| Existing | Direct slices | 1,073 | 1,333 | 1,218 | 843 | 3/3 |
| Existing | Batches | 1,080 | 1,325 | 1,227 | 748 | 3/3 |

The current code wraps each 256 KiB PNG text slice in a Blob. One experiment passed the slices directly to the final JSON Blob. The other grouped up to 16 slices per intermediate Blob. All 54 files matched their inputs after excluding the save timestamp. No kernel kills occurred. The small sample and variable garbage collection limit conclusions about speed or memory.

### Where the peaks occurred

The table below shows a separate profiled run of the current code for each database at the same limit. Each cell is the highest sampled anonymous memory in MiB across the entire container during that window. These values include memory already in use. They cannot be added or attributed to one function.

| Database | Save | Layer PNG | Mask PNG | JSON assembly | Handoff to observed completion |
|---|---:|---:|---:|---:|---:|
| Indexed | 1 | 926 | 878 | 938 | 1,089 |
| Indexed | 2 | 1,256 | 1,191 | 1,262 | 1,414 |
| Indexed | 3 | 1,263 | 1,193 | 1,266 | 1,273 |
| Existing | 1 | 965 | 896 | 956 | 956 |
| Existing | 2 | 1,278 | 1,187 | 1,265 | 1,414 |
| Existing | 3 | 1,354 | 1,291 | 1,358 | 1,501 |

All six files matched. All 24 windows had samples, with no dropped readings or kernel kills. Brief spikes can still fall between readings. On both second saves, memory reached 1,414 MiB after handoff. It was already above 1,250 MiB during layer encoding. In the ordinary runs the third Restore alone peaked at a median of 1,179 MiB with the index and 1,250 MiB without it. The next comparison should track which buffers survive each project switch and completed download.

### Checks at 1536 MiB and full-size Undo

We repeated the current build with and without the index. Each database had one temporary profile with sampling, one without instrumentation and one disk-backed profile with sampling. All 18 files matched. All six runs reached 1536 MiB with zero kernel kills. These passes leave no demonstrated headroom under this limit.

| Database | Third Save in temporary profile (MiB) | Third Save in disk-backed profile (MiB) |
|---|---:|---:|
| Indexed | 1,267 | 1,084 |
| Existing | 1,353 | 1,164 |

A separate indexed run at 2048 MiB verified all five files after three restores, Undo and Redo. It reached the cap with zero kills. The two saves following Undo and Redo peaked at 1,022 and 1,142 MiB respectively in the ordinary Save window.

## Saving after three masked restores on 14 December 2026

**What changed.** The editor can retain one byte per pixel in Undo for large masks whose RGB values can be reconstructed exactly. It retains all four channels for other masks and for the active layer during a touch gesture. Save still uses the same encoder, file format and 80 MiB limit. History still counts each step at its full logical size.

**Retained pixels before Save.** We compared the merged build (`a1da7211`, worker `452452060eeb`) with worker `481214dc1911` in desktop Chromium. Each opened three different 4000 × 4000 projects in sequence. In a separate diagnostic, the reader kept weak references to full-size canvas readbacks and 16,000,000-byte alpha arrays. It requested garbage collection just before the third Save and counted the live arrays. All six downloads matched their respective input hashes.

| Pixel arrays retained across two Undo steps | Merged build | Compact masks |
| --- | ---: | ---: |
| Two layers | 128 MB | 128 MB |
| Two masks | 128 MB | 32 MB |
| Total | 256 MB | 160 MB |

The reduction was **96 MB (91.6 MiB)**, or 75% of the mask bytes and 37.5% of all tracked history pixels. The count excludes live canvases, PNG encoding, downloads, browser storage and file caches. It measures retained bytes after collection and cannot predict peak browser memory.

### Serial comparison at 2048 MiB

We ran each build three times per database type in fresh, temporary Linux ARM64 Chromium contexts, one container at a time. Each Playwright 1.62.0 container used two CPUs, 256 MiB of shared memory, no swap and no external network. The table shows median sampled peak anonymous memory in MiB for each Save. These figures exclude the subsequent file checks.

| Database | Build | First Save | Second Save | Third Save |
| --- | --- | ---: | ---: | ---: |
| New index | Merged | 895 | 1,251 | 1,239 |
| New index | Compact masks | 975 | 1,196 | 1,312 |
| Existing | Merged | 1,038 | 1,256 | 1,231 |
| Existing | Compact masks | 1,076 | 1,300 | 1,511 |

**Peak memory remains open.** The third Save sample was higher with compact masks in both configurations. Each build produced 20 matching downloads, including an extra Undo and Redo pair on one indexed run. There were no kernel kills. Four of six runs on the merged build and all six on the compact build reached the cumulative container limit. Sampling covers the whole container every 25 ms and at phase boundaries. It can miss short spikes.

The comparison excludes earlier overlapping baseline runs and two incomplete attempts interrupted by the container runtime. Those attempts produced no final kernel counters.

### Checks at 1536 MiB

All six runs on `481214dc1911` reached the cap. All 18 downloads matched, with zero kernel kills. The temporary profiles had one sampled run and one unsampled run per database type. Each disk-backed profile had one sampled run. The same three source projects and browser limits applied throughout. The following numbers cover only the third Save, from click to download event.

| Chromium profile | Database | Sampled peak anonymous memory |
| --- | --- | ---: |
| Temporary | New index | 1,430 MiB |
| Temporary | Existing | 1,292 MiB |
| Disk-backed | New index | 872 MiB |
| Disk-backed | Existing | 1,067 MiB |

A separate experiment captured PNGs asynchronously. In single disk-backed comparisons it increased the third Save sample from 1,027 to 1,304 MiB with the index and from 992 to 1,296 MiB without it. We dropped the experiment. Single runs are sensitive to collection timing. The earlier failures below remain relevant on machines with limited memory.

### Other full-size checks

On `481214dc1911`, both Chromium filter modes passed four same-page restores followed by Undo and Redo, once with sampling and once without. All four 16 MP JPEG sessions reached 1536 MiB. The concurrent checkpoint test passed once per mode, peaking at 1,440,600,064 bytes in worker mode and 1,235,128,320 in fallback. All six runs produced the same filtered image hash. The 4000 × 3990 layered PSD passed in WebKit at 2560 MiB, peaking at 2,653,364,224 bytes. No kernel kills occurred in these seven runs.

## Three masked recovery projects on 14 December 2026

**First listing.** For three unrelated 4000 × 4000 projects, median peak anonymous memory while opening the chooser fell from 850 to 524 MiB (38%) in a new profile. An existing database without the index measured 806 MiB. The editor keeps database version 1 so earlier builds can still open it. Existing databases receive no migration.

Each project has different layer and mask pixels. The script closes the fixture tab, uses **Load** in a separate tab, advances the clock by 31 seconds, waits for the checkpoint to commit and closes the writer. A single reader tab lists all three copies before each Restore and downloads each restored project. SHA-256 covers the entire JSON, including both PNGs and layer settings, excluding only the final save timestamp. The original CI runs used 768 × 768 projects.

The test counts embedded PNG characters returned to JavaScript through IndexedDB. Before each selection the previous build and existing databases read all three projects (213,294,560 characters). The new index returned only metadata. Each Restore read one selected project. The counts exclude browser-internal reads.

### Comparison at 2048 MiB

We compared `8575cd35` (worker `6992986d1c0e`) against worker `452452060eeb` in temporary Chromium contexts. For each configuration, three sampled runs and one uninstrumented run passed. All 36 downloads matched with no kernel kills. Each run used a fresh Linux ARM64 Playwright 1.62.0 container with two CPUs, 256 MiB shared memory, no external network and no swap.

| Median peak anonymous memory (MiB) | Previous | Existing database | New index |
| --- | ---: | ---: | ---: |
| First chooser | 850 | 806 | 524 |
| First Restore | 1,101 | 1,005 | 944 |
| First Save and verification | 1,568 | 1,072 | 989 |
| Second chooser | 1,356 | 1,331 | 928 |
| Second Restore | 1,248 | 1,286 | 1,192 |
| Second Save and verification | 1,439 | 1,404 | 1,411 |
| Third chooser | 1,134 | 1,129 | 801 |
| Third Restore | 1,610 | 1,296 | 1,200 |
| Third Save and verification | 1,457 | 1,273 | 1,312 |

Samples cover the whole container at phase boundaries and every 25 ms. They can miss brief peaks. The first chooser includes navigation and startup. Save includes creating and hashing the download. The new build assembles large PNGs in 256 KiB pieces. Both storage and download changes were present, so the comparison cannot isolate their individual effects. The cumulative kernel peak, including file caches, reached the cap in four previous, two existing-database and one indexed run.

### Pressure at 1536 MiB

Each cell counts successful runs out of three, two sampled and one uninstrumented. All 18 attempts reached the limit. A run requires three matching downloads and zero kernel kills.

| Chromium profile | Previous | Existing database | New index |
| --- | ---: | ---: | ---: |
| Temporary | 0/3 | 1/3 | 1/3 |
| Disk-backed | 2/3 | 3/3 | 3/3 |

All three temporary indexed runs produced matching files, but two recorded a kill. The disk-backed results leave no proven headroom. Earlier exploratory runs that kept the generator tab open also failed during Save. Those runs are excluded from the matched comparison above.

Installed Chrome on macOS passed both full-size read checks. The 16 MP two-copy tests also passed four sessions with Undo and Redo and two concurrent-save runs at 1536 MiB in Linux Chromium. The 15.96 MP PSD passed in Chromium at 2048 MiB, Firefox at 2560 MiB and twice in WebKit at 2560 MiB.

**Separate WebKit recovery check.** Passing the 1152 × 1152 masked JSON as a Playwright buffer exhausted memory during Load at 1536 MiB on both builds. Both passed at 2560 MiB. Selecting the same JSON from disk passed once on the previous build and twice on the new build at 1536 MiB without a kernel kill. Both new runs still reached the cap. The test now uses a file and retains the original byte comparisons.

## Measurements on 12 December 2026

### Recovery history and concurrent saves

We compared the merged build (`bc0efcba`, service worker `afae6b157eb3`) with the new build (service worker `6992986d1c0e`). The two 4000 × 4000 images in this test are the original photo and a sharpened version. Repeated switches allow the new build to share identical history pixels. The two images still have distinct recovery records.

**Retained history.** A separate Chromium diagnostic on macOS counted full-size pixel buffers after each of the four switches. We kept weak references to 4000 × 4000 `ImageData` objects returned by `getImageData` during the switches, requested garbage collection after verifying each exported PNG and summed the live buffers. Both builds passed the image comparisons, Undo and Redo.

| After switch | Previous build | New build |
| --- | ---: | ---: |
| 1 | 64 MB | 64 MB |
| 2 | 128 MB | 128 MB |
| 3 | 192 MB | 128 MB |
| 4 | 256 MB | 128 MB |

The fourth switch retained two fewer full-size buffers, a saving of 128,000,000 bytes (about 122 MiB). Each Undo step still counts against the same history limits. Different pixels require separate storage, so this saving depends on what the user restores.

**Constrained runs.** Each attempt ran in a fresh Linux ARM64 Playwright 1.62.0 container with 1536 MiB of memory, two CPUs, no external network, 256 MiB of shared memory and no swap. These runs used ordinary garbage collection. Some containers ran alongside other tests. Each had its own memory limit and counters. Each column gives the median sampled peak anonymous memory in MiB across three worker and three fallback attempts, with the range in parentheses. The baseline stopped after the fourth switch. The new build also exported after Undo and Redo.

| Step | Previous build | New build |
| --- | ---: | ---: |
| Second tab opens and saves | 1,035 (952–1,306) | 930 (756–1,104) |
| First repeated Restore | 892 (735–1,257) | 868 (836–1,264) |
| Second repeated Restore | 977 (877–1,100) | 1,065 (870–1,333) |
| Third repeated Restore | 1,195 (887–1,250) | 1,262 (1,102–1,386) |
| Fourth repeated Restore | 1,128 (1,104–1,376) | 1,179 (1,131–1,227) |
| Export after the fourth Restore | 1,027 (1,009–1,081) | 982 (946–1,073) |
| Undo after the fourth Restore | — | 1,060 (1,007–1,103) |
| Redo | — | 1,104 (1,094–1,230) |

All twelve measured runs passed. Six additional runs on the new build without sampling also passed. Together the twelve new runs completed 48 same-page restores and twelve Undo and Redo pairs. No run recorded an out-of-memory kill. All 18 runs reached the 1,610,612,736-byte limit including file cache. The median for the fourth Restore rose from 1,128 to 1,179 MiB. The smaller retained history did not reduce peak memory consistently.

**Closing the writer.** During development, three of four runs without sampling timed out opening the recovery chooser. Chromium counted two records but could fail to read a large value after the second tab closed. An IndexedDB trace showed the same read error on three more requests. Three sessions with a disposable disk-backed profile passed.

We isolated the failure by writing a 55,832,957-byte value in one tab and closing it immediately after its transaction completed. In a temporary Chromium context, all eight default writes and eight writes with strict durability failed a direct read from the other tab. All sixteen reads passed with a disk-backed profile. Queuing a read of the same key inside the write transaction, without using the result in JavaScript, passed all eight attempts in the temporary context. The new build does this for projects with at least 1,048,576 characters of embedded image and mask data. This protects future saves in the tested case. It cannot repair an already unreadable copy.

**Simultaneous saves.** All six `--concurrent` runs on each build recovered both 16 MP versions with matching PNGs. The median sampled peak during the saves was 852 (810–864) MiB on the previous build and 865 (826–923) MiB on the new build. The highest kernel totals were 1,511,870,464 and 1,497,337,856 bytes respectively. The lock coordinates periodic writes, but the browser still reads the large values. These results show no consistent reduction in peak memory during saves.

**Desktop regression checks.** Installed Chrome 158 on macOS passed both 16 MP workflows with workers enabled and disabled. A separate [installed RC2 upgrade](project-compatibility.md#upgrade-from-the-shipped-rc2-app) preserved the four-layer project after an interrupted install and cold offline restart. On Linux the 15.96 MP layered PSD passed in Chromium at 2048 MiB and Firefox and WebKit at 2560 MiB. The kernel recorded peaks of 1,657,372,672 bytes in Chromium, 1,711,161,344 in Firefox and 2,348,814,336 and 2,285,350,912 in two WebKit runs, with no out-of-memory kills.

### Earlier export measurements

We compared the same 16 MP JPEG on the previous build (`6523081e`, service worker `d4b565e9c0ce`) and the development build (`afae6b157eb3`). Each build passed three Chromium worker runs and three fallback runs at 1536 MiB. All twelve restored the same filtered pixels. Each attempt used a fresh Linux ARM64 Playwright 1.62.0 container with two CPUs, no external network, 256 MiB of shared memory and no swap.

The application now encodes a single plain full-size raster directly. This avoids creating a 4000 × 4000 intermediate canvas with 64,000,000 bytes of RGBA pixels. The browser can still allocate memory for encoding. Resized documents still use the compositor because direct resampling changed translucent pixels in WebKit. A separate layered export test compares decoded PNG and JPEG pixels with and without the intermediate canvas and checks all 256 PNG alpha values.

The table shows median sampled peak anonymous memory in MiB across the six runs per build, with the range in parentheses. Each export phase starts before the export dialog opens and ends after the download. PNG verification runs in a separate phase.

| Export | Previous build | Development build |
| --- | ---: | ---: |
| Original | 433 (428–436) | 388 (386–412) |
| Sharpened | 607 (569–675) | 579 (531–591) |
| After Undo | 565 (562–797) | 635 (516–738) |
| After manual Load | 779 (645–819) | 759 (566–776) |
| After Restore | 712 (659–1,011) | 843 (644–929) |

The first export used less memory in every measured run. Later exports varied in both directions. The highest whole-run peaks were similar at 1,498,357,760 and 1,497,972,736 bytes respectively. These measurements include data retained from earlier steps and cannot show how much memory the encoder alone used.

### Two large recovery copies

The first ten `--sessions` attempts used `afae6b157eb3` at 1536 MiB. Nine passed. In one fallback run, the browser crashed while waiting for the second tab to save. The kernel reported two out-of-memory kills. Immediately before opening that tab, the test had created a full-size canvas to verify the first restored PNG.

The revised test compares the first restored PNG to its previously decoded reference using a streaming SHA-256 hash. This keeps the verifier from allocating a second full image in the reopened editor. The application, inputs, memory cap and nine exports per attempt stayed the same.

All ten repeats passed, five worker and five fallback. Across the 40 same-page restores every PNG matched. All ten reached the total memory cap of 1,610,612,736 bytes, including file cache, with no out-of-memory events. The earlier failure remains relevant. Changing how the test verifies the download does not establish a safe memory margin for the app. Installed Chrome 158 on macOS also passed both modes without a container cap.

Three runs per mode used `--memory`. The table shows the second tab's peak and the four Restore peaks across those six runs.

| Step | Median sampled peak in MiB | Range in MiB |
| --- | ---: | ---: |
| Second tab opens and saves | 1,126 | 1,043–1,282 |
| First repeated Restore | 827 | 741–1,131 |
| Second repeated Restore | 910 | 847–1,080 |
| Third repeated Restore | 1,129 | 981–1,320 |
| Fourth repeated Restore | 1,155 | 1,034–1,180 |

Each Restore sample starts after choosing a copy and ends when the recovery dialog closes. Measurements include the browser, editor history and test processes. They cannot establish how much each contributed.

### Layered PSD regression check

The earlier build (`afae6b157eb3`) passed the 15.96 MP PSD workflow in Chromium at 2048 MiB and in Firefox and WebKit at 2560 MiB. The kernel reported no out-of-memory events. Peaks were 1,515,237,376 bytes for Chromium, 1,706,180,608 for Firefox and 2,072,510,464 and 2,243,022,848 for the two WebKit runs. Each run included an export after Undo.

## Earlier recovery measurements on 12 December 2026

The earlier development build had service worker SHA-256 prefix `d4b565e9c0ce`. Each attempt used a fresh Linux ARM64 Playwright 1.62.0 container with two CPUs, no external network, 256 MiB of shared memory and no swap. Installed Chrome on macOS also passed the full JPEG workflow without a container cap.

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

In this earlier test, the native image reader used short-lived Blob URLs for large layer and mask PNGs. To compare the builds, we ran the same instrumented script against the previous production bundle (`b1260724`, worker `3b8951a0b484`) and the new one. Each column covers three worker and three fallback attempts. The table gives the median of each phase’s sampled peak anonymous memory in MiB, with the range in parentheses.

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
