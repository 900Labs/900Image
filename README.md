<p align="center">
  <img src="public/favicon.svg" width="88" alt="900Image logo" />
</p>

<h1 align="center">900Image</h1>

<p align="center">
  <strong>A private, offline-first image editor that runs entirely in your browser.</strong><br />
  Layers, masks, adjustments, PSD import, batch processing, and export—without uploads, subscriptions, or desktop installation.
</p>

<p align="center">
  <a href="https://github.com/900Labs/900Image/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/900Labs/900Image/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="LICENSE"><img alt="License: GPL-3.0-or-later" src="https://img.shields.io/badge/license-GPL--3.0--or--later-00c9c9" /></a>
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-00c9c9" />
  <img alt="PWA and offline ready" src="https://img.shields.io/badge/PWA-offline--ready-00c9c9" />
</p>

<p align="center">
  <a href="#getting-started">Get started</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="https://www.900labs.com/impact">Why it exists</a>
</p>

## Why 900Image exists

> **Technology shouldn't have a zip code.**

Modern creative software is essential infrastructure, but subscription pricing, cloud dependence, unreliable connectivity, and hardware requirements exclude too many people and small businesses—especially across developing economies.

900Image is part of the [900 Labs impact initiative](https://www.900labs.com/impact): building enterprise-grade, open-source business tools for the 900 million+ people in developing economies who are priced out of the software modern companies depend on.

| Principle | What it means here |
|---|---|
| **Free forever** | The complete editor is open source under GPL-3.0-or-later. No premium tier, usage limit, or surprise paywall. |
| **Enterprise-grade quality** | Tests, CI, accessible controls, documented security boundaries, and conservative resource guardrails are part of the product—not afterthoughts. |
| **Local-first architecture** | Images and projects stay in the browser. There is no backend, account, telemetry, analytics, or upload pipeline. The installed PWA works offline after its first load. |
| **Community-maintained** | The roadmap, contribution process, security policy, and technical decisions live in this repository so anyone can inspect, improve, and adapt the tool. |

Download [v0.9.0-rc.2](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.2) for prerelease testing. Keep a copy of older projects before [updating adjustment controls](docs/user-guide.md#sharing-with-an-older-editor). RC1 cannot open version 2 files. Stable release remains blocked pending the [remaining validation](docs/release/0.9.0-rc.2-validation-matrix.md#checks-still-required).

The development build adds [live clipping](docs/user-guide.md#clipping-layers), Lighter Color and Darker Color. It combines nested raster masks and imports supported PSD shapes, gradient overlays, clipped color adjustments (Brightness/Contrast, Curves and Hue/Saturation), drop shadows and outside strokes as [pixel layers](docs/user-guide.md#open-and-edit-an-image). Projects using clipping or either new blend mode save as **version 3**. RC2 cannot open them. Keep an editable copy and export a PNG for people using older versions.

[User guide](docs/user-guide.md) · [Self-hosting](docs/deployment.md) · [Roadmap](ROADMAP.md)

![900Image editing a layered sunset landscape with a navigator, filters and layer controls](docs/images/editor.png)

## Privacy in one sentence

Your images never leave your browser. 900Image has no server component and makes no runtime network request for editing, analytics, telemetry, or AI processing.

## Features

### Layers
- Add, delete, duplicate, rename, and reorder layers (drag-and-drop)
- 14 blend modes including Lighten, Darken, Lighter Color and Darker Color
- Per-layer opacity, visibility toggle, and blend mode
- **Layer masks** — Select **Paint mask** and use **Hide** or **Reveal** without changing the image pixels
- **Adjustment layers** — Edit the underlying image without changing its source pixels. [Older projects](docs/user-guide.md#adjust-light-and-color) keep their original appearance.
- Merge down with mask and opacity compositing, or flatten all layers
- Layer thumbnails with live updates

### Tools
- **Move** — Drag layers to reposition
- **Crop** — Interactive crop with live preview
- **Brush** — Color, size, hardness, opacity and optional pen pressure for size
- **Eraser** — Erase with the same size, hardness, opacity and pressure controls
- **Gradient** — Drag a two-color linear gradient or choose an angle and apply it to the layer or selection
- **Fill (Paint Bucket)** — Flood fill with tolerance slider
- **Eyedropper** — Sample colors from the canvas
- **Clone Stamp** — Alt+click to set source, paint to clone
- **Text** — Font family, size, color, bold, italic
- **Rectangle / Ellipse / Line** — Shape tools with stroke/fill modes, stroke width, corner radius
- **Rectangle Selection** — Select regions for copy/cut/paste
- **Magic Wand** — Select contiguous pixels by color similarity with tolerance control

### Adjustments (Destructive + Non-Destructive)
- Brightness, contrast, saturation
- Hue, temperature, vibrance, exposure
- Highlights and shadows with signed controls for bright and dark areas
- Live preview with commit/reset

### Filters
- Grayscale, sepia, invert
- Gaussian blur and sharpen use a worker on layers of 262,144 pixels or more when available
- One-click presets with live preview

### Transform
- Resize canvas with optional aspect ratio lock
- Rotate 90° CW/CCW
- Free rotate by arbitrary angle (canvas or active layer)

### Export & Output
- **Export** — PNG, JPEG and browser-supported WebP with optional resizing
- **Batch Processing** — Apply resize, format conversion, and adjustments to multiple images at once
- **Print** — Paper size selection (A4, Letter, Legal, etc.), orientation, fit mode, margins, live preview
- **PSD Import** — Import Photoshop files with layers, opacity, supported blend modes, and masks preserved where the PSD data maps to browser canvas features (via ag-psd)

### Project Management
- **Save/Load** — Serialize projects to JSON files with layers, masks, and adjustment-layer metadata
- **Recovery** — Separate local copies for open projects, a recovery chooser and warnings for unsaved work
- **Project-file validation** — Imported projects must embed PNG layer data and cannot reference external image URLs

### UX
- **Undo/Redo** — Memory-budgeted history with up to 50 steps
- **Navigator** — Click the minimap on wider screens to jump across the canvas
- **Zoom controls** — Zoom in/out, actual size, fit to screen
- **Grid** — Toggle grid overlay with configurable size and snap-to-grid for pointer-based crop, selection, move, drawing, shape, and text placement tools
- **Status bar** — Cursor coordinates, canvas dimensions, layer count, zoom level
- **Image info** — Dimensions, file size estimate, layer count
- **Toast notifications** — Non-blocking success/error messages
- **Keyboard controls** let you pan and zoom, reorder layers, operate masks and navigate dialogs. You can turn off single-letter shortcuts in the status bar.
- **Languages** include English, Spanish, French, Portuguese, Arabic (RTL), Hindi and Swahili. The browser remembers the selected language offline when local storage is available. Native-speaker review is pending.
- **Mobile layout** — Collapse **Editor panels** to enlarge the canvas. Scroll the tool and status bars horizontally.

### Privacy & Offline
- **Progressive Web App** — Works fully offline after first load
- **100% client-side** — No server, no telemetry, no analytics. Images never leave your browser.
- **Offline-safe project files** — Project JSON imports reject external image URLs before loading layer images.
- **Constrained editor imports** — Toolbar, drag/drop, and batch image imports are limited to supported raster formats and files that pass type, size, and file-signature checks.
- **Aggregate memory admission** — Projects, PSD layers/masks, editor layers, batch outputs, and undo snapshots are checked against decoded-memory budgets instead of relying only on compressed file size.

## Tech Stack

- **Svelte 5** — Compiles to vanilla JS, no virtual DOM runtime
- **Vite** — Fast dev server and optimized builds
- **HTML5 Canvas 2D** — Universal browser support, no GPU dependencies
- **TailwindCSS** — Utility-first styling with small production bundle
- **vite-plugin-pwa** — Service worker caching and installable manifest
- **ag-psd** — Photoshop file import support

## Getting Started

### Prerequisites

- Node.js 20.19+, 22.12+, or 24+

### Development

```bash
git clone https://github.com/900Labs/900Image.git
cd 900Image
npm ci
npm run dev
```

Open `http://localhost:5173` in your browser.

### Build

```bash
npm run build
npm run preview
```

### Type Check

```bash
npm run check
```

### Tests

```bash
npm run test
npm run test:coverage
```

Run the production [browser checks](docs/release/0.9.0-rc.2-validation-matrix.md) for a specific browser after installing its test binary.

```bash
npm run build
npm run fixtures:release
npx playwright install chromium
npm run test:browser -- chromium
npm run test:recovery -- chromium
npm run test:layers -- chromium
npm run test:psd -- chromium
npm run test:large-image -- --size=smoke
npm run test:adjustments -- chromium
npm run test:history -- chromium
npm run test:accessibility -- chromium
npm run test:languages -- chromium
npm run test:input -- chromium
npm run test:upgrade -- chromium
npm run test:installed -- chromium
```

See the [architecture guide](docs/architecture.md) for the document model, recovery rules, image processing and test coverage. The [large-image and PSD checks](docs/release/large-image-and-psd.md) include optional full-size runs and their memory limits.

The [desktop and language checks](docs/release/desktop-accessibility-languages.md) cover native file pickers, keyboard focus, translated controls and offline language selection.

The [real-project and installed upgrade checks](docs/release/project-compatibility.md) cover public PSDs, rotated photos, offline recovery and a Linux desktop shortcut. Some complex PSDs lose visual details on import. Compare with the original before exporting.

## Usage

1. **Open an image** — Click "Open" or drag and drop an image file onto the canvas. PSD files are also supported.
2. **Edit** — Use the toolbar tools, apply adjustments/filters, or work with layers
3. **Layers** — Add blank layers, duplicate, reorder by dragging, toggle visibility, adjust opacity, change blend modes, add masks, or create adjustment layers
4. **Export** — Click "Export" to save as PNG, JPEG, or WebP where supported. Use "Batch" to process multiple images. Use "Print" for physical output.
5. **Save project** — Use "Save" to serialize your work to a JSON file for later editing

### Keyboard Shortcuts

Use **Skip to canvas** to reach the editor. See the [keyboard guide](docs/user-guide.md#keyboard-shortcuts) for layer navigation, canvas focus and shortcut preferences.

| Key | Action |
|-----|--------|
| `V` | Move tool |
| `C` | Crop tool |
| `B` | Brush tool |
| `E` | Eraser tool |
| `G` | Fill (paint bucket) tool |
| `D` | Linear gradient |
| `I` | Eyedropper tool |
| `S` | Clone stamp tool |
| `T` | Text tool |
| `M` | Rectangle selection tool |
| `W` | Magic wand tool |
| `R` | Rectangle shape tool |
| `O` | Ellipse shape tool |
| `L` | Line shape tool |
| `Ctrl/Cmd+Z` | Undo |
| `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` | Redo |
| `Ctrl/Cmd+E` | Export dialog |
| `Ctrl/Cmd+S` | Save project |
| `Ctrl/Cmd+C` | Copy selection |
| `Ctrl/Cmd+X` | Cut selection |
| `Ctrl/Cmd+V` | Paste (as new layer) |
| `Ctrl/Cmd+Shift+V` | Paste in-place |
| `Ctrl/Cmd+=` | Zoom in |
| `Ctrl/Cmd+-` | Zoom out |
| `Ctrl/Cmd+0` | Actual size (100%) |
| `Ctrl/Cmd+'` | Toggle grid |
| `Enter` | Apply crop |
| `Escape` | Cancel crop |

## Performance

Designed for older hardware and low-bandwidth environments:

- No virtual DOM runtime (Svelte 5 compiles to direct DOM updates)
- Canvas 2D API (works on any GPU/driver, no WebGL required)
- The main editor script is about 123 kB gzipped. The optional PSD parser adds about 84 kB gzipped.
- Editing runs locally. The service worker caches static assets and checks for app updates.
- Resource guardrails protect lower-memory devices:
  - Maximum canvas/layer size: 8,192px per side and 16,000,000 total pixels
  - Maximum image file: 50 MiB
  - Maximum PSD file: 100 MiB
  - Maximum project file: 80 MiB
  - Maximum layers: 40
  - Maximum batch size: 50 files
  - Maximum retained decoded document pixels: 256 MiB RGBA-equivalent
  - Maximum retained batch output: 256 MiB
  - Undo history is capped at 50 steps and 256 MiB; snapshots that cannot fit are skipped before pixel copies are allocated

## Project Structure

```
900Image/
├── src/
│   ├── lib/
│   │   ├── canvas/           # Canvas engine (layer model, renderer, viewport, flood fill, magic wand)
│   │   ├── filters/          # Adjustments and filter presets
│   │   ├── stores/           # Svelte 5 runes state (editor.svelte.ts, toast.svelte.ts)
│   │   ├── utils/            # Image loading, export, print, batch, PSD import, project save/load, i18n, math
│   │   │                     # Resource limits and safe error helpers live in utils/limits.ts
│   │   ├── locales/          # Translation files (en, es, fr, pt, ar, hi, sw)
│   │   ├── types.ts          # TypeScript types and constants
│   │   ├── components/       # Svelte UI components
│   │   └── __tests__/        # Vitest test suite
│   ├── App.svelte            # Main layout
│   ├── main.ts               # Entry point
│   └── app.css               # Global styles + Tailwind
├── public/                   # Static assets (favicon, PWA icons)
├── .github/workflows/        # CI (type check + build + test)
├── index.html
├── vite.config.ts
├── vitest.config.ts
├── tailwind.config.js
└── package.json
```

## Contributing

Contributions of every size are welcome—from bug reports and translations to performance work and new tools. Start with [CONTRIBUTING.md](CONTRIBUTING.md), check the [roadmap](ROADMAP.md), and open an issue before investing in a large feature so the design can be aligned early.

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues should be reported privately using [SECURITY.md](SECURITY.md), not filed as public issues.

The latest repository-wide review is summarized in the [July 2026 security and quality audit](docs/audits/2026-07-security-and-quality-review.md).

Contributions must include matching documentation updates when behavior, workflows, public APIs, or contributor expectations change.

For release verification, use [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

## License

900Image is licensed under **GPL-3.0-or-later**. See [LICENSE](LICENSE).

## Part of the 900 Labs Ecosystem

- [900Invoice](https://github.com/900Labs/900Invoice) — Enterprise-grade invoicing for developing economies
- [900Word](https://github.com/900Labs/900Word) — Offline-first word processor with ODT/DOCX support
- [900Image](https://github.com/900Labs/900Image) — Browser-based image editor (this project)
