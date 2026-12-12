# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| Current 0.9.0 release candidate | Yes, for private vulnerability reports during prerelease testing |
| 0.8.x   | Yes       |
| < 0.8   | No        |

## Reporting a Vulnerability

If you discover a security vulnerability in 900Image, please report it responsibly:

1. **Do not** open a public GitHub issue
2. Email **security@900labs.com** with a description of the vulnerability
3. Include steps to reproduce if possible
4. You will receive a response within 48 hours

## Security Considerations

900Image is a fully client-side application with no server component:

- **No telemetry or analytics** — the app does not send any data anywhere
- **No external API calls** — all processing happens in the browser
- **No authentication** — there is no login or user accounts
- **Local image storage** — the editor processes images in memory and keeps per-project recovery copies in IndexedDB. Starting fresh or downloading a project leaves those copies in the browser profile. Use **Recover projects** to discard individual copies, or clear site data to remove local storage and the app cache.
- **Editor preferences** use local storage for a language code and the single-letter shortcut setting. Both controls work for the current page if storage is blocked. These preferences contain no images or project names.
- **Project files are untrusted input** — imported `.json` projects are schema-validated, must embed PNG layer data, and cannot reference external image URLs.
- **Resource limits are enforced** — imported documents are bounded by compressed-file, per-canvas, layer-count, aggregate decoded-memory, adjustment-work, batch-output, and pre-allocation history budgets. PSD bitmap data is decoded only after raw structure and cumulative pixel admission.
- **Content Security Policy** — `index.html` includes a production-safe CSP meta tag that permits same-origin app assets, local `data:`/`blob:` image previews, and service workers while blocking object/embed content.

If you find that any network request is being made that shouldn't be, please report
it as a security issue.

## Deployment Headers

When deploying on a host that supports HTTP response headers, prefer this CSP header over relying only on the HTML meta tag:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-src 'none'; frame-ancestors 'none'
```

Keep `data:` and `blob:` in `img-src` because the editor renders imported images, thumbnails, and exports locally in the browser.

## Security Design Invariants

Changes should preserve these properties:

- No runtime upload, telemetry, analytics, or external image-loading path.
- Project files may embed validated PNG data only; external layer URLs remain rejected.
- Untrusted files are checked at the narrowest practical boundary before cumulative canvas or history allocation.
- Optional parsers remain isolated behind dynamic imports and explicit file, structure, and memory limits.
- User-facing failures remain recoverable and visible without leaking local image contents.
