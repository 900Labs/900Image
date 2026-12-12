<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';
  import { renderComposite } from '../canvas/renderer';

  let navCanvas: HTMLCanvasElement = $state()!;
  function renderNav() {
    if (!editor.hasImage || !navCanvas?.offsetWidth) return;
    const navCtx = navCanvas.getContext('2d');
    if (!navCtx) return;
    const nw = navCanvas.width;
    const nh = navCanvas.height;
    navCtx.fillStyle = '#181825';
    navCtx.fillRect(0, 0, nw, nh);

    const scale = Math.min(nw / editor.width, nh / editor.height);
    const dw = editor.width * scale;
    const dh = editor.height * scale;
    const dx = (nw - dw) / 2;
    const dy = (nh - dh) / 2;

    // Scale before compositing so adjustments and clipping never need a
    // second document-sized buffer just to paint the 140 × 100 navigator.
    const width = Math.max(1, Math.round(dw));
    const height = Math.max(1, Math.round(dh));
    const previews = editor.layers.map(layer => {
      function preview(source: HTMLCanvasElement) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')!.drawImage(source, layer.x * scale, layer.y * scale,
          layer.width * scale, layer.height * scale);
        return canvas;
      }
      return { ...layer, x: 0, y: 0, width, height, canvas: preview(layer.canvas),
        mask: layer.maskEnabled && layer.mask ? preview(layer.mask) : null };
    });
    navCtx.save();
    try {
      navCtx.translate(Math.round(dx), Math.round(dy));
      renderComposite(navCtx, previews, width, height);
      navCtx.globalCompositeOperation = 'destination-over';
      navCtx.fillStyle = '#313244';
      navCtx.fillRect(0, 0, width, height);
    } finally {
      navCtx.restore();
      for (const layer of previews) {
        layer.canvas.width = 0;
        if (layer.mask) layer.mask.width = 0;
      }
    }

    const vp = editor.viewport;
    const viewX = dx + (-vp.panX / vp.zoom) * scale;
    const viewY = dy + (-vp.panY / vp.zoom) * scale;
    const viewW = (vp.viewportWidth / vp.zoom) * scale;
    const viewH = (vp.viewportHeight / vp.zoom) * scale;

    navCtx.strokeStyle = '#89b4fa';
    navCtx.lineWidth = 1;
    navCtx.strokeRect(viewX, viewY, viewW, viewH);
  }

  function onNavClick(e: MouseEvent) {
    if (!editor.hasImage) return;
    const rect = navCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const nw = navCanvas.width;
    const nh = navCanvas.height;
    const scale = Math.min(nw / editor.width, nh / editor.height);
    const dw = editor.width * scale;
    const dh = editor.height * scale;
    const dx = (nw - dw) / 2;
    const dy = (nh - dh) / 2;
    const canvasX = (x - dx) / scale;
    const canvasY = (y - dy) / scale;
    const vp = editor.viewport;
    vp.panX = vp.viewportWidth / 2 - canvasX * vp.zoom;
    vp.panY = vp.viewportHeight / 2 - canvasY * vp.zoom;
    editor.triggerRender();
  }

  $effect(() => {
    editor.needsRender;
    renderNav();
  });
</script>

{#if editor.hasImage}
  <div class="hidden md:block absolute top-3 right-3 z-10 bg-surface-dark/90 border border-surface-lighter rounded-lg p-1.5 shadow-lg">
    <canvas
      bind:this={navCanvas}
      width="140"
      height="100"
      onclick={onNavClick}
      class="rounded cursor-pointer block"
    ></canvas>
    <p class="text-[10px] text-gray-600 text-center mt-0.5">{i18n.t('navigator.title')}</p>
  </div>
{/if}
