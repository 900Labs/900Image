# 900Image User Guide

This guide covers v0.9.0-rc.3. For the previous release, see the [RC2 user guide](https://github.com/900Labs/900Image/blob/v0.9.0-rc.2/docs/user-guide.md).

900Image edits images in your browser. Image processing stays on your device. There is no account or image upload service. Once the app has loaded and its service worker has cached the app shell, it can open offline.

## Open and edit an image

Choose **Open** or drag files onto the editor. Supported raster formats are PNG, JPEG, WebP, GIF, and BMP. You can also import PSD files. PSD support depends on whether the file's layers, masks, and blend modes map to browser canvas features.

Keep the original PSD. The editor uses available raster pixels first. When a shape has a simple closed path with a solid RGB fill, the editor can turn it into a separate pixel layer. You can paint on the result. The original path handles are unavailable. A file with no usable layers or a single vector shape with a confirmed saved image can open as one merged Background layer.

A supported linear or reflected gradient overlay appears as a clipped pixel layer with the suffix **/ Gradient**. Hide it to compare the original paint, or change its opacity. The gradient stops are rasterized. If a standalone shape has zero fill, only the effect contributes paint. The editor keeps that paint on the shape itself.

The editor can turn Brightness/Contrast, Curves, Hue/Saturation (including Colorize), Invert and some Exposure adjustments into named pixel layers. Exposure can combine gain, offset and gamma in 8-bit RGB files. You can edit imported masks. [Clipping requires project version 3](#clipping-layers).

An adjustment can affect the paint directly beneath it or the entire visible image below it. The editor checks that the image below a document adjustment is fully opaque. It can also keep the order of adjustments in a visible, unmasked Pass Through group at full opacity. A simple Normal group with one paint layer can keep an adjustment and following clips within that layer’s outline.

Some nested Normal and Screen groups open with one visible layer named **/ Composite** above the hidden original paint layers. It captures the group’s colors, masks and adjustments together. You can paint on the copy or change its opacity. To work on a source layer, hide **/ Composite** and show the original layers you need. The separate group controls and adjustment settings are unavailable. Showing both the copy and the originals can make edges look too opaque.

Each copy records the visible result of earlier adjustments at import time. Changing a lower mask or repainting the original does not update the copies above it. Hide the copies from the top down to see the original or work on it. Check colors where hue ranges overlap. Complex nested adjustments and document adjustments over transparency can be missing.

A clipped layer can open with a separate **/ Color Overlay** layer above it. Lower the overlay’s opacity to bring back the original color. On some rectangles, **/ Vector Stroke** keeps the base border visible above the clipped artwork. These are pixel layers. If you repaint or hide the original, edit or hide its effects separately.

This works for a single solid Normal overlay on the first clipped layer when its pixels are either fully opaque or clear. The base can have a mask with soft edges. A mask on the clipped layer, translucent paint or a more complex mix of effects can leave the overlay out. [See the comparison with Photoshop](release/project-compatibility.md#clipping-and-color-overlays).

Look for **/ Shadow** and **/ Stroke** layers. Supported shadows and solid outside strokes appear beneath the original. Inside strokes follow the inner edge. Centered strokes cover both sides of the edge. Both sit above the original. When a clipped shape has a supported pair of solid inside and outside strokes, the two **/ Stroke** layers surround it in the stack. Both stay clipped to the same base.

On a simple paint layer with reduced opacity, the inside stroke can clip to the paint while the outside stroke sits behind it. A solid outline can also follow the edge of a shape where its fill fades to transparent. If the project reaches an import limit, only the outside stroke may fit.

On an isolated raster rectangle or ellipse with a fading fill, a three-pixel solid outside stroke can keep its opaque band and translucent outer edge. A three-pixel centered stroke can cover the fading paint as well as the edge. Hide **/ Stroke** to see the original paint.

These refinements apply to a single solid Normal stroke at full opacity. For centered strokes, the fade must run in a consistent direction along each axis. Compare the result with the original if the layer has a mask, touches other artwork, contains texture or uses a different stroke width.

On small, isolated vector shapes with a fading linear gradient, a solid one-pixel inside or outside stroke can follow both the outer edge and the holes. The outline stays on its own **/ Stroke** layer. Hide it to check the original fill. Compare curved edges with the original, especially where the inside stroke meets translucent paint. If the stored paint disagrees with the shape, the editor uses the paint to trace the outline.

Some fading vector shapes also keep a horizontal or vertical gradient outline. A rectangle with a linked pattern can keep its outline when the PSD contains the tile and a matching saved preview. If the editor cannot verify the pattern, it leaves that outline out. You can paint on the imported **/ Stroke** layer or hide it to see the original shape. The gradient stops and pattern settings are no longer live. Check translucent edges and mixed styles, especially when group opacity is reduced. Parts of a stroke can be missing. Move or hide each layer separately. Text also stays rasterized. Check lettering, soft shadows and corners against the original.

The editor includes group names in layer names. Hidden groups start hidden. Active group masks combine with each base layer’s enabled mask. You can edit the combined mask. The individual masks cannot be separated again. An active group mask takes the place of a disabled child mask. For overlapping Normal layers under soft group masks, the editor can adjust the lower masks from the innermost group outward to keep the result from looking too opaque. For some partly transparent groups with a single mask, the editor also accounts for the group opacity where layers overlap. These masks reflect the original layer order. After moving or hiding a layer, check for gaps in the layers below it. Disable a lower mask to see its original paint. Feathered masks, other blend modes and reduced group opacity can still look different.

Some effects, adjustments, blend modes and complex paths are unsupported. If a clip has no clear base or needs nested clipping boundaries, affected layers may start hidden. Compare the result with the original before exporting. See [examples of affected files](release/project-compatibility.md#what-the-public-files-showed).

Each imported raster image becomes a layer. Opening a PSD replaces the document. Use the layer panel to select, reorder, rename, duplicate, hide, or change the opacity of layers. Add masks and adjustment layers from the layer controls. Select a tool from the toolbar or use its shortcut below. Brush, eraser, fill, selection, text, shape, crop, and move tools act on the canvas. Clone Stamp uses Alt-click to set its source.

Finish dragging a shape before using **Undo** or **Redo**. Switching layers during the drag cancels the preview so it cannot change the newly selected layer.

**Merge Down** combines the active layer and the layer below, baking their masks and opacity into the result. It can be unavailable when combining the pair would change how other layers render. Save a project before flattening if you want to keep masks and adjustments editable.

On a phone, use the **Editor panels** control below the canvas to show or hide tool settings and layer controls. The Navigator minimap is hidden on narrow screens. One finger uses the selected tool. Drag with two fingers to zoom and pan. The canvas captures touch gestures, so use **Editor panels** to reach its settings. On desktop, hold Alt and drag with other tools to pan. With Clone Stamp selected on an active layer, Alt-click sets the sample point. Middle mouse drag also pans.

<img src="images/mobile.png" alt="900Image mobile editor preview" width="260">

When using a pen, enable **Use pen pressure** in Brush or Eraser settings to vary stroke size by pressure. The option affects pen input. Mouse and touch strokes use a constant size. Hardness changes the edge of a mark. Opacity applies to each mark, so overlapping marks can build up within one stroke.

The **Gradient** tool draws a linear gradient between the selected start and end colors. Drag on the canvas to set its direction and length, or choose an angle and select **Apply Gradient**. A selection restricts the fill.

On a pixel layer, choose **Add layer mask**, turn on **Paint mask**, then select **Hide** or **Reveal**. Paint with the brush or eraser tool to edit the mask. Toggle the mask to compare its effect, or remove it from the layer.

The editor accepts up to 50 MiB per raster image, 100 MiB per PSD, 8,192 pixels on either canvas side, and 16 million canvas pixels. A document can have up to 40 layers. The shared decoded image memory budget is 256 MiB. Imports or edits that exceed a guardrail are rejected or stopped with a message.

## Adjust light and color

Select a layer and expand **Advanced**. **Highlights** changes bright areas and **Shadows** changes dark areas. Move either slider right to lighten or left to darken. **Vibrance** increases color intensity most in muted colors. Move it left to reduce color. Zero leaves the image unchanged.

On a pixel layer, choose **Apply** to commit the preview or **Reset** to discard it. Use an adjustment layer to keep the sliders editable.

When an older layer already uses one of these three controls, the editor keeps its original rendering. To try the corrected controls, select that layer and choose **Update controls**. The slider values stay the same but the picture may change. Choose **Undo** to restore the previous appearance. Other layers keep their own settings.

### Choosing a blend mode

Select a pixel layer and open **Blend Mode**. **Lighter Color** compares the sum of red, green and blue in each pixel and keeps the color with the higher total. **Darker Color** keeps the lower total. With equal totals the upper layer wins. For a channel-by-channel comparison, choose **Lighten** or **Darken**. Opacity and masks still control how much paint appears.

### Clipping layers

Put a texture or paint layer above a shape. Select the upper layer and choose **Clip to layer below**. Paint appears only where the base has visible pixels. Edit the base or its mask to change that boundary. Hiding the base hides the whole stack. Each clipped layer can still have its own mask.

Consecutive **Clipped** layers share the first ordinary layer below them. Move the base to move the stack. You can reorder the clipped layers within it. Turn clipping off before moving one elsewhere. Releasing a layer makes it the base for any clipped layers immediately above it. Deleting a base hides and releases its clipped layers. **Undo** restores the links. To combine the full image, keep an editable copy before choosing **Flatten**.

### Sharing with an older editor

Keep a copy of the original project before updating. The editor chooses the file version automatically.

| What the project contains | Saved version | Compatibility |
| --- | --- | --- |
| Live clipping, Lighter Color or Darker Color, even on a hidden layer | 3 | Opens in RC3. RC1 and RC2 cannot open it. |
| None of the above, and a live layer uses corrected Highlights, Shadows or Vibrance at a nonzero value | 2 | Opens in RC2 and RC3. RC1 cannot open it. |
| Neither of the above | 1 | Uses the original format. |

Export a flattened PNG to share the visible result with someone using an older editor. Project files retain the full pixels of hidden and clipped layers, including areas outside their visible boundaries.

## Save, recover, and export

Use **Save** or Ctrl+S on Windows and Linux, or Command+S on macOS, to download a project JSON file. Use **Load** to reopen one. Project files embed PNG data for their layers. Project files have an 80 MiB limit on both save and load. If a save exceeds it, the editor warns you and cancels the download. Reduce the project size before trying again. A flattened image export can preserve the visible result, but it loses editable layers.

The dot beside **Save** marks unsaved changes. Finish or reset an active edit first. The editor asks before replacing unsaved work with a new canvas, a PSD, a project file or a recovered project. Your browser may also warn when you leave. The dot clears when the editor starts the project download. If you cancel the browser's save dialog, download the file again before leaving.

While the editor prepares a download, wait for **Save**, **Undo** and **Redo** to become available again. The file captures the project when you pressed **Save**. If you make another edit while waiting, save again to include it.

On a slow device the browser can withdraw permission to start a download while a large project is being prepared. If Save reports an encoding error and no download starts, keep the tab open and press **Save** again. After that timeout the editor uses its ordinary saving method for the rest of the tab session.

### Recover a project

The editor checks for changes about every 30 seconds and tries again when the page becomes hidden. Each open project with layers gets its own recovery copy in this browser profile on this site. A second tab can edit independently. If two tabs edit the same recovered copy, the editor saves each version separately. When both tabs are due to save at once, one may wait briefly for the other to finish.

If you used this site before the update, the list may take longer to appear because the browser reads older copies one at a time. Choose **Recover projects** once and wait for the list. On supported browsers, the editor scans older copies and opens some large images in the background. If another tab updates a copy while the list is open, reopen **Recover projects** to see the latest version. The editor checks the saved time again before restoring or discarding a copy. If the browser cannot start a worker, the editor reads the copy directly and can still prepare large downloads one layer or mask at a time on supported browsers. Keep the same browser profile and site data. Clearing them can delete your recovery copies.

1. Reopen the editor or choose **Recover projects** in the toolbar.
2. Select a copy by date, dimensions and layer count, then choose **Restore**. Use **Save** to download a portable backup.
3. Choose **Start fresh** to leave all copies in place. To free space, select an unwanted copy, choose **Discard** and confirm. Only that copy is removed.

**Save** downloads the current project. **Restore** opens a browser copy that may be missing edits made since the last automatic save. Before switching large projects, check that the download finished. Use **Load** to reopen the downloaded file.

If autosave fails, keep the tab open. Use **Save** and check that the project file downloaded. If the browser could not encode a layer or mask, the unsaved dot stays visible. Close other unused tabs and try **Save** again. The editor keeps the previous recovery copy and retries at the next automatic save. **Restore** can only bring back the last successful checkpoint.

Recovery copies stay in IndexedDB even after a project download. Private browsing, clearing site data or a full storage quota can prevent recovery. A final save when closing the tab is never guaranteed. Keep a project file for important work.

You can switch between saved copies with **Recover projects**. Choose **Undo** to return to the previous document while it is still in history, or **Redo** to reopen the restored version.

If **Load** or **Restore** says the browser lost access to a layer or mask, the editor stops the switch. Your current project stays open and the recovery copy remains available. Close unused tabs, then try **Load** or **Restore** again. Keep the copy until you have checked the result.

If the editor says it could not restore a step, check the current project and save it before trying **Undo** or **Redo** again. Close unused tabs first. The history controls remain available after a failed attempt.

Large masked projects can still exhaust browser memory during Restore, Save, Undo or Redo. On a low-memory device, save a separate copy before switching projects and close unused tabs. In [limited-memory tests](release/0.9.0-rc.3-validation-matrix.md#large-projects), Undo could close the tab even after Save succeeded. Check that the download finished before switching again. Keep the recovery copy until you have opened and checked a downloaded project. **Discard** removes that copy.

### Export and print

Choose **Export** to create PNG, JPEG, or WebP output. Flatten to include the visible composite, including masks and adjustments. Active-layer export uses the layer's raw pixels and its own aspect ratio when resizing. Choose **Print** for paper size, orientation, fit, and margins. Allow the print popup if the browser blocks it.

In **Batch Processing**, select up to 50 images, choose the output settings and click **Process**. When more than one conversion succeeds, **Download All (ZIP)** saves the finished images together. Extract the ZIP to use them, or choose **Download** on a result row to save one image directly. Duplicate names get a number so both images survive extraction. A single successful result downloads as an image. Failed conversions stay listed and are left out of the ZIP.

Changing the file selection clears the previous results. Download them first. If the editor cannot prepare the ZIP, you can still download the successful images individually. After several rapid downloads the next one may pause briefly. Check your browser’s downloads before closing the editor.

WebP export depends on the browser's canvas encoder. When the browser cannot produce a valid WebP, the format is disabled with a message. PNG and JPEG remain available when their encoders work.

Blur and sharpen use a web worker for images with at least 262,144 pixels. Smaller images run the filter on the main thread. If a worker cannot start, the editor falls back to the main thread.

## Language and keyboard preferences

Choose English, Spanish, French, Portuguese, Arabic, Hindi or Swahili in the status bar. Scroll the bar horizontally on smaller screens. Arabic places the inspector on the left on desktop. Filenames and layer names can use a different reading direction from the surrounding text.

Clear **Single-letter shortcuts** in the status bar to prevent a single letter from changing tools. Modified shortcuts such as Undo and Save still work. Both preferences are local to this browser profile and site. If local storage is blocked, they apply until you reload the page.

## Keyboard shortcuts

Use **Skip to canvas** at the start of the page, or Tab to the canvas after opening a document. Tool shortcuts work outside editable fields when no dialog is open. Arabic and Devanagari input can use the corresponding physical letter positions outside text composition. Keyboard hints on a Mac use ⌘ for Command and ⇧ for Shift.

In a dialog, use Tab and Shift+Tab to move between controls. Escape returns to the opener. The initial recovery prompt requires an explicit choice. **Start fresh** keeps the saved copies. In **Batch Processing**, press Enter or Space on the file chooser to select files.

| Key | Action |
| --- | --- |
| Arrow keys on the canvas | Pan the view |
| Plus, Equals or Minus on the canvas | Zoom in or out |
| Home on the canvas | Fit the image to the view |
| Enter or Space on a layer | Select the layer |
| F2 on a layer | Rename it, then use Enter to save or Escape to cancel |
| Alt/Option+Up or Down on a layer | Move it up or down in the stack |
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

Use the keyboard to add a mask, switch painting mode and select Reveal or Hide. Freehand painting still requires a pointing device.

## Offline use and limits

Before going offline, open 900Image online and let it finish loading. If your browser offers installation, install it and choose to open it in a separate window. Close the app and reopen it once offline to check that the browser cached the editor.

You can open local files, edit, export images and download an editable project while offline. Use the same browser profile and site to find recovery copies. Keep a downloaded project file before clearing site data or switching browsers.

The PWA updates its cached app automatically, but an already-open page can continue running its previous version. Reload or reopen the app after a deployment to use the latest version. Browser and device support still varies, particularly for PSD file picking, downloads, canvas memory, WebP encoding, and mobile touch behavior. The [RC3 validation matrix](release/0.9.0-rc.3-validation-matrix.md) lists the browsers tested and the device checks still needed.
