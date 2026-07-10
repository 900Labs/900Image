# 900Image Security and Quality Review — July 2026

## Executive Summary

A repository-wide review of 900Image revision `532f71b` found **no critical or high-severity vulnerabilities**. The application is a static, client-only Svelte PWA with no backend, authentication, database, analytics, telemetry, or runtime image-upload path.

The review identified one medium and five low resource-exhaustion issues involving cumulative browser canvas, parser, adjustment-render, batch-import, and undo-history work. All six are remediated by the accompanying hardening change and covered by focused regression tests.

One browser-engine-specific question remains deferred: whether supported raster decoders can allocate a harmful oversized decoded surface before the application receives dimensions and applies its post-decode canvas guard. The current per-file, signature, dimension, pixel, document, and history limits still constrain the surrounding workflow, but this exact decoder behavior needs isolated Chromium, Firefox, and WebKit measurement.

## Scope

- All 95 tracked files at revision `532f71b`
- 80 executable, configuration, test, and workflow review rows
- Image, PSD, project, clipboard, batch, export, print, autosave, and history paths
- PWA/service-worker and Content Security Policy configuration
- GitHub Actions and dependency lockfile
- Community health, contributor, security, and release documentation

## Threat Model

The primary untrusted boundary is local content supplied by another person and opened in the victim's browser: raster images, PSDs, project JSON, and clipboard images. Protected assets are local image confidentiality, unsaved-work integrity, browser availability on lower-memory devices, the no-network privacy promise, and supply-chain integrity.

There is no account, authorization, tenant, server, or remote API boundary in this repository.

## Findings and Resolution

| Severity | Finding | Resolution |
|---|---|---|
| Medium | Project files combined per-layer limits into a multi-gigabyte aggregate decoded-canvas request. | A shared 256 MiB decoded-document budget now includes every project layer and mask before import. |
| Low | History snapshots copied pixels before enforcing the 256 MiB budget and retained one oversized entry. | Snapshot size is estimated before `getImageData`; unsafe snapshots clear history with a visible notice, and zero retained entries are allowed. |
| Low | Adjustment layers multiplied full-canvas render work without an aggregate bound. | Project and interactive adjustment stacks now use a conservative 48,000,000-pixel work budget. |
| Low | PSD bitmap parsing occurred before application layer, depth, and cumulative pixel checks. | PSDs are read as raw compressed channel data, structurally preflighted, and decoded only after admission. |
| Low | PSD conversion could retain parser canvases alongside a second full application canvas set. | Accepted PSD leaves are decoded and released one at a time after aggregate layer/mask accounting. |
| Low | Multi-file raster import bounded each file but not the accumulated document and history state. | Every addition uses the shared document budget and the toolbar stops the batch at the first resource-limit result. |

## Additional Quality Fixes

- Flood fill and magic wand now use fixed-size typed-array queues with enqueue deduplication instead of potentially large JavaScript number stacks.
- Layer duplication enforces the global layer-count and decoded-document limits.
- Batch processing caps retained output blobs at 256 MiB.
- Text insertion is capped at 10,000 characters and 100 lines.
- Crop, resize, rotate, and flip preserve layer IDs, masks, adjustment metadata, opacity, visibility, and blend modes.
- Canvas transforms cannot grow the resulting decoded document past the shared budget.
- Resize now uses the correct source and destination rectangles when scaling positioned layers.

## Dependency and Automation Results

- `npm audit`: zero known vulnerabilities across 557 resolved dependencies at review time.
- The lockfile is committed and the root lock metadata now matches package version `0.8.0`.
- Dependabot now checks npm and GitHub Actions weekly.
- CI runs type diagnostics, tests, and the production build without repository-write or secret-processing logic.

## Verification

The remediated branch passed:

```text
npm run check  -> 0 errors, 0 warnings
npm test       -> 119 tests passed across 15 files
npm run build  -> production and PWA build succeeded
git diff --check -> passed
local HTTP probe -> 200 OK
```

Focused regressions verify aggregate project layers and masks, the accepted budget boundary, adjustment work, PSD layer/depth admission, pre-allocation history rejection, transform-state preservation, and fixed-size flood-fill behavior.

## Remaining Work

- Run isolated, memory-capped decoder experiments in current Chromium, Firefox, and WebKit to close the deferred raster preflight question.
- Add representative layered PSD fixtures for full import compatibility tests.
- Add cross-browser end-to-end tests and visual regression coverage; current browser UI verification remains manual.
- Keep optional parsers code-split and revisit budgets with measured lower-memory device data rather than silently raising limits.

Security vulnerabilities should be reported privately using [SECURITY.md](../../SECURITY.md).
