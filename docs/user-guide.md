# 900Image User Guide

900Image edits images in your browser. Image processing stays on your device. There is no account or image upload service. Once the app has loaded and its service worker has cached the app shell, it can open offline.

## Open and edit an image

Choose **Open** or drag files onto the editor. Supported raster formats are PNG, JPEG, WebP, GIF, and BMP. You can also import PSD files. PSD support depends on whether the file's layers, masks, and blend modes map to browser canvas features.

Each imported image becomes a layer. Use the layer panel to select, reorder, rename, duplicate, hide, or change the opacity of layers. Add masks and adjustment layers from the layer controls. Select a tool from the toolbar or use its shortcut below. Brush, eraser, fill, selection, text, shape, crop, and move tools act on the canvas. Clone Stamp uses Alt-click to set its source.

On a phone, use the **Editor panels** control below the canvas to show or hide tool settings and layer controls. The Navigator minimap is hidden on narrow screens. One finger uses the selected tool. Drag with two fingers to zoom and pan. The canvas captures touch gestures, so use **Editor panels** to reach its settings. On desktop, hold Alt and drag with other tools to pan. With Clone Stamp selected on an active layer, Alt-click sets the sample point. Middle mouse drag also pans.

<img src="images/mobile.png" alt="900Image mobile editor preview" width="260">

When using a pen, enable **Use pen pressure** in Brush or Eraser settings to vary stroke size by pressure. The option affects pen input. Mouse and touch strokes use a constant size. Hardness changes the edge of a mark. Opacity applies to each mark, so overlapping marks can build up within one stroke.

The **Gradient** tool draws a linear gradient between the selected start and end colors. Drag on the canvas to set its direction and length, or choose an angle and select **Apply Gradient**. A selection restricts the fill.

On a pixel layer, choose **Add layer mask**, turn on **Paint mask**, then select **Hide** or **Reveal**. Paint with the brush or eraser tool to edit the mask. Toggle the mask to compare its effect, or remove it from the layer.

The editor accepts up to 50 MiB per raster image, 100 MiB per PSD, 8,192 pixels on either canvas side, and 16 million canvas pixels. A document can have up to 40 layers. The shared decoded image memory budget is 256 MiB. Imports or edits that exceed a guardrail are rejected or stopped with a message.

## Save, recover, and export

Use **Save** or Ctrl+S on Windows and Linux, or Command+S on macOS, to download a project JSON file. Use **Load** to reopen one. Project files embed PNG data for their layers. Project files have an 80 MiB limit on both save and load. If a save exceeds it, the editor warns you and cancels the download. Reduce the project size before trying again. A flattened image export can preserve the visible result, but it loses editable layers.

The editor also writes an autosave to this browser's IndexedDB about every 30 seconds. On a later visit, it offers to restore a valid autosave or discard it. Autosave depends on browser storage remaining available. Clearing site data, using private browsing, or browser storage limits can remove or prevent it, so save a project file for important work. Autosaves are local to the same browser profile and site origin.

Choose **Export** to create PNG, JPEG, or WebP output. You can set quality, resize the result, and choose a flattened image or the active layer. Choose **Print** for paper size, orientation, fit, and margins. Batch processing accepts multiple images for resize, format conversion, and adjustments.

WebP export depends on the browser's canvas encoder. When the browser cannot produce a valid WebP, the format is disabled with a message. PNG and JPEG remain available when their encoders work.

Blur and sharpen use a web worker for images with at least 262,144 pixels. Smaller images run the filter on the main thread. If a worker cannot start, the editor falls back to the main thread.

## Keyboard shortcuts

Shortcuts work when a dialog is closed and focus is outside an editable field.

| Key | Action |
| --- | --- |
| V | Move |
| C | Crop |
| B | Brush |
| E | Eraser |
| G | Fill |
| D | Gradient |
| I | Eyedropper |
| S | Clone Stamp |
| T | Text |
| M | Rectangle Selection |
| W | Magic Wand |
| R | Rectangle |
| O | Ellipse |
| L | Line |
| Ctrl/Command+Z | Undo |
| Ctrl/Command+Y or Ctrl/Command+Shift+Z | Redo |
| Ctrl/Command+E | Open Export |
| Ctrl/Command+S | Save project |
| Ctrl/Command+Plus or Equals | Zoom in |
| Ctrl/Command+Minus | Zoom out |
| Ctrl/Command+0 | Actual size |
| Ctrl/Command+' | Toggle grid |
| Escape | Cancel crop |

Hold Shift while dragging a rectangle or ellipse to constrain its proportions. For the Line tool, Shift constrains its angle. Press Enter to apply a crop. Escape cancels crop, text entry, or a gradient preview.

## Offline use and limits

Offline use starts only after the app has been opened online and its service worker has installed and cached the app shell. A first visit without a network connection cannot load the app. Image edits stay in the current browser session. Saved project files and autosaves are separate from the app cache.

The PWA updates its cached app automatically, but an already-open page can continue running its previous version. Reload or reopen the app after a deployment to use the latest version. Browser and device support still varies, particularly for PSD file picking, downloads, canvas memory, WebP encoding, and mobile touch behavior. The [RC2 validation matrix](release/0.9.0-rc.2-validation-matrix.md) lists the browsers tested and the device checks still needed.
