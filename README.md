# 900Image

900Image is a free, open-source image editor that runs in your browser. Open a photo or layered PSD, edit it with masks and adjustments, then save an editable project or export a finished image. You can keep working offline without an account or subscription.

[Download RC2](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.2) · [RC2 user guide](https://github.com/900Labs/900Image/blob/v0.9.0-rc.2/docs/user-guide.md) · [Self-hosting](docs/deployment.md) · [Roadmap](ROADMAP.md) · [CI](https://github.com/900Labs/900Image/actions/workflows/ci.yml)

![900Image editing a layered sunset landscape with a navigator, filters and layer controls](docs/images/editor.png)

## Why it exists

A shop owner preparing product photos or a teacher making classroom materials should be able to finish the job even when the connection drops. [900 Labs](https://www.900labs.com/impact/) builds open-source tools for people and communities priced out of subscription software. 900Image brings that work to image editing.

## Current release

**[v0.9.0-rc.2](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.2) is a prerelease.** It includes editable layer masks, two-color gradients, brush and eraser controls, and separate recovery copies for open projects. [Validation is still in progress](docs/release/0.9.0-rc.2-validation-matrix.md#checks-still-required), including physical iOS and Android testing.

The **development build** adds [live clipping](docs/user-guide.md#clipping-layers), Lighter Color and Darker Color. It also improves keyboard access and imports more PSD shapes, masks, gradients, adjustment stacks, shadows and strokes.

Keep a copy of the original project before [updating adjustment controls](docs/user-guide.md#sharing-with-an-older-editor) or sharing work with someone on an older editor.

| Project uses | Saved format | Compatibility |
| --- | --- | --- |
| Original controls and blend modes | Version 1 | RC1, RC2 and development |
| An adjustment layer with updated Highlights, Shadows or Vibrance at a nonzero value | Version 2 | RC2 and development |
| Clipping, Lighter Color or Darker Color | Version 3 | Development only |

The editor saves the highest version required by any layer, including hidden layers. **RC2 cannot open version 3 projects.** Export a PNG if someone only needs the finished image.

## Getting started

The release ZIP contains a ready-to-serve website. To try it locally with Python 3 installed, download the ZIP and its matching checksum from the [release page](https://github.com/900Labs/900Image/releases/tag/v0.9.0-rc.2). Follow the verification instructions there, extract the archive and run this command from the folder containing `dist`.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open `http://127.0.0.1:8000` in your browser. For a shared installation, [serve the contents of `dist` at the root of an HTTPS site](docs/deployment.md). Opening `index.html` directly from disk does not enable offline installation.

Let the production app finish loading so the service worker can cache it. If your browser offers **Install**, you can add an app shortcut. Reopen the same address in the same browser profile and check that it works offline before relying on it.

## First steps

1. Choose **Open** or drag an image onto the canvas. Keep the original PSD if you import layered artwork.
2. Crop or resize the image. Add a layer for text or brushwork. To hide part of a pixel layer, select it, choose **Add layer mask**, turn on **Paint mask** and choose **Hide**.
3. Choose **Save** to download an editable JSON project. Use **Load** to reopen that file later.
4. Choose **Export** for PNG, JPEG or WebP where supported. Use **Batch** to resize or convert several images, or **Print** to preview a page. The development build saves multiple batch results in [one ZIP](docs/user-guide.md#export-and-print).

## Features

| Task | Tools |
| --- | --- |
| Select and retouch | Rectangle selection, magic wand, brush, eraser, clone stamp, fill and eyedropper |
| Draw and compose | Layers, masks, opacity, blend modes, gradients, text, rectangles, ellipses and lines |
| Adjust color | Brightness, contrast, saturation, hue, temperature, exposure, vibrance, highlights and shadows |
| Apply filters | Grayscale, sepia, invert, Gaussian blur and sharpen |
| Navigate | Zoom, pan, grid snapping, navigator and [keyboard shortcuts](docs/user-guide.md#keyboard-shortcuts) |
| Work in your language | English, Spanish, French, Portuguese, Arabic with right-to-left layout, Hindi and Swahili |

The [user guide for the development build](docs/user-guide.md) covers selections, adjustment layers, printing, shortcuts and recovery. Native-speaker review of the translations remains open.

## PSD compatibility

900Image imports PSD files and saves editable work in its own project format. Complex files can look different from the source. Compare your first export with a reference image before making changes.

The development build imports supported Curves, Hue/Saturation with Colorize, Invert, Brightness/Contrast and Exposure adjustments as editable pixel layers. Supported [solid color overlays](docs/release/project-compatibility.md#clipping-and-color-overlays) and strokes stay editable on the same clipping base.

Some nested groups open with a visible **/ Composite** layer. The original paint layers stay hidden underneath. To edit them, hide the composite and show the layers you need. The composite stays as it was at import. See [PSD import details](docs/user-guide.md#open-and-edit-an-image) and [examples and known differences](docs/release/project-compatibility.md).

## Data and privacy

Editing happens on your device. 900Image has no image upload service, analytics or telemetry. The browser downloads the app files and checks for updates. Project files embed layer images and reject external image URLs.

The editor periodically saves [recovery copies](docs/user-guide.md#recover-a-project) in this browser profile for this site. **Restore** opens a checkpoint that may be older than your last edit. The development build [keeps the previous copy](docs/release/project-compatibility.md#interrupted-editing-and-color-profiles) if the browser returns an empty image while saving a layer or mask. Private browsing, clearing site data or running out of storage can prevent recovery. Use **Save** to download a project file after an autosave warning or before switching browsers.

## Performance and limits

The editor uses Canvas 2D and loads the PSD parser on demand. In the development build measured on 27 December 2026, the editor script was about 149 kB and the optional PSD parser was about 84 kB, both gzipped.

| Resource | Limit |
| --- | --- |
| Canvas or layer | 8,192 pixels per side and 16 million pixels total |
| Input file | 50 MiB for a raster image, 100 MiB for a PSD, 80 MiB for a project |
| Document | 40 layers and 256 MiB of decoded layer and mask data |
| Batch | 50 files and 256 MiB of retained output |
| Undo history | Up to 50 steps within 256 MiB |

Large projects need extra memory while opening, editing and saving. The development build [releases temporary images sooner](docs/release/large-image-and-psd.md#peak-memory-during-the-third-restore) when restoring large projects. Undo uses less memory for large opaque layers during project switches and for [large black or white masks](docs/release/large-image-and-psd.md#undo-memory-for-large-masks), including masks with soft edges. New profiles can list large recovery copies without reading their image data. Older profiles read one copy at a time and [combine repeated requests](docs/release/large-image-and-psd.md#recovery-lists-and-project-switches-on-25-december-2026). On supported browsers, the editor [scans older copies in small batches](docs/release/large-image-and-psd.md#older-recovery-lists-and-save-without-workers), opens large images and prepares downloads in the background. If a worker cannot start, the editor [saves eligible projects one image or mask at a time](docs/release/large-image-and-psd.md#saving-a-masked-project-before-undo-without-workers). Save, Undo and Redo pause while the download is prepared. Switching or saving large projects can still exhaust browser memory. Close unused tabs and check that your download finishes before closing the editor.

## Development

900Image uses Svelte 5, TypeScript, Vite, Tailwind CSS, Canvas 2D, ag-psd and vite-plugin-pwa. Use Node.js 20.19 or later in the 20.x series, 22.12 or later in 22.x, or 24 and above. CI uses Node.js 22.

```sh
git clone https://github.com/900Labs/900Image.git
cd 900Image
npm ci --strict-peer-deps --engine-strict
npm run dev
```

Open the URL printed by Vite. To check the production build and preview offline behavior, run the following commands in the repository.

```sh
npm run check
npm run test:coverage
npm run build
npm run preview
```

The [release checklist](RELEASE_CHECKLIST.md#required-local-checks) lists the browser commands and prerequisites. See the [architecture guide](docs/architecture.md), [desktop and language checks](docs/release/desktop-accessibility-languages.md) and [installed upgrade tests](docs/release/project-compatibility.md#upgrade-from-the-shipped-rc2-app) for details.

## Contributing and support

Bug reports, translations, test files made with invented data and focused fixes are welcome. Read the [support guide](SUPPORT.md), [contributing guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). Discuss large features before starting work and update the documentation with behavior changes.

Report security issues privately through the [security policy](SECURITY.md). The [July 2026 review](docs/audits/2026-07-security-and-quality-review.md) records the findings from that audit.

Explore [other 900 Labs projects](https://github.com/900Labs?tab=repositories).

## License

900Image is licensed under **GPL-3.0-or-later**. See [LICENSE](LICENSE).
