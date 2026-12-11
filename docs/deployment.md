# Self-hosted Deployment

900Image builds to static files. It has no application server, database, account system, or runtime image upload endpoint. Serve the production build over HTTPS from a static host that serves `index.html` for the application route and returns the generated JavaScript, CSS, icons, manifest, and service worker with their correct content types.

## Build and preview

Use a supported Node.js release from the `engines` field in `package.json`.

```sh
npm ci
npm run check
npm test
npm run build
npm run preview
```

The deployable site is the generated `dist/` directory. Preview it locally before publishing. The PWA and offline cache should be checked on the actual deployment origin because browser service workers require a secure context, normally HTTPS. Localhost is treated as secure for development.

## Serve from the root path

The current build is configured for the origin root. Its manifest uses `/` for `scope` and `start_url`, and the HTML and editor use root-absolute asset paths such as `/favicon.svg`. Deploy at a host root such as `https://images.example.com/`.

Hosting below a path such as `/editor/` is not configured. Changing only the hosting directory will break asset paths, PWA scope, or service-worker behavior. A subpath deployment needs a coordinated Vite base, manifest scope and start URL, and application asset-path change, followed by browser validation.

## Content Security Policy

`index.html` includes a CSP meta policy. Preserve it in the served HTML. It allows same-origin scripts and connections, inline styles, data and blob images, and blob workers, while blocking objects, frames, and external form targets. If the host adds an HTTP `Content-Security-Policy` header, make sure it permits the same required resources. Multiple CSP policies combine restrictively, so a stricter host header can prevent the editor or its worker from running.

The editor processes image data locally. Its production code may fetch same-origin app assets and the service worker may read cached same-origin resources. Do not add analytics, remote image services, or external runtime dependencies without revisiting the privacy statement and CSP.

Autosaves use IndexedDB under the deployed site origin and are attempted about every 30 seconds. Browser storage quotas can reject an autosave, and changing the domain or scheme creates a different origin with a separate storage area. Users should download project JSON files for portable backups before changing hosts or browser profiles. The editor reports autosave failures in the interface.

## Cache and PWA updates

The PWA plugin uses automatic service-worker updates and precaches built HTML, JavaScript, CSS, SVG, PNG, and ICO assets. Configure the host or CDN to serve the latest `index.html` and service-worker file after each release. Keep those update-control files fresh at the origin and intermediary caches. Fingerprinted build assets can use long-lived immutable caching.

After publishing, open the deployed site online, confirm the service worker installs, then reload once with the network unavailable to check the cached app shell. An already-open tab may still show its previous version. Close or reload existing clients and reopen the site when checking a release update. Test upgrades from the previous deployed build as well as a fresh install.

Blur and sharpen use a module web worker for images at or above 512 × 512 pixels. The CSP must allow same-origin module workers. When worker startup is unavailable, the editor runs the filter on the main thread. Browser resource limits still apply to large canvas operations.

WebP export uses the browser's canvas encoder. The export and batch interfaces detect encoder support and disable WebP when the browser cannot produce valid WebP data. Include a WebP export check in browser release validation.

## Release checks

Before promoting a build, run the local checks above and consult the [v0.9.0-rc.1 release validation matrix](release/0.9.0-rc.1-validation-matrix.md) for historical browser and device coverage. Confirm the deployed HTML preserves CSP, the root path serves assets and the manifest, supported imports and exports work, and offline reload succeeds after an online visit. Validate the current build on its target browsers and physical mobile devices before describing those surfaces as supported.
