# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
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
- **Images never leave the browser** — all image data stays in memory/localStorage/IndexedDB
- **Project files are untrusted input** — imported `.json` projects are schema-validated, must embed PNG layer data, and cannot reference external image URLs.
- **Resource limits are enforced** — oversized images, PSDs, projects, canvases, layer counts, and batches are rejected before expensive browser allocations.

If you find that any network request is being made that shouldn't be, please report
it as a security issue.
