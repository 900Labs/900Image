# Release Checklist

Use this checklist before tagging a release. [RC2 validation](docs/release/0.9.0-rc.2-validation-matrix.md) tracks current evidence. Stable promotion remains blocked.

## Required Local Checks

```bash
npm ci
npm run check
npm run test
npm run build
npm run fixtures:release
npx playwright install chromium firefox webkit
npm run test:browser -- chromium firefox webkit
```

Use `npm run test:browser -- msedge` with an installed Microsoft Edge. Use `chrome` for installed Google Chrome.

Run `npm audit --omit=dev` only when you are comfortable sending dependency metadata to the npm registry, preferably after the repository is public.

## Manual Browser Checks

- Open the production build with `npm run preview`.
- Load PNG, JPEG, WebP, and PSD files within documented limits.
- Confirm oversized images, PSDs, project files, exports, and batches show user-facing errors.
- Confirm a project file containing an external layer URL is rejected before any network request is made.
- Verify undo/redo for brush, eraser, move, shape, crop, resize, rotate, layer settings, filters, and adjustments.
- Verify save/load preserves layers, masks, and adjustment-layer metadata.
- Verify autosave restore and discard.
- Check PNG, JPEG, WebP and print. Verify that unsupported WebP export is disabled and no mislabeled file downloads.
- Verify offline reload after the first successful PWA load.
- Verify the production deployment serves the documented CSP header, or at minimum preserves the CSP meta tag from `index.html`.
- Smoke test current Chrome, Firefox, Safari, and Edge.
- Smoke test iOS Safari and Android Chrome with touch drawing and pinch zoom.

## Release Criteria

- No known Critical or High findings remain open.
- Documentation reflects current commands, limits, and privacy behavior.
- `SECURITY.md`, `SUPPORT.md`, `CONTRIBUTING.md`, issue templates, and PR template are present.
- PWA manifest references only files that exist in `public/`.
- No telemetry, analytics, or external runtime calls are introduced.
- License remains GPL-3.0-or-later.
