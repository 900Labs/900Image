<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';
  import { onMount } from 'svelte';

  let navCanvas: HTMLCanvasElement = $state()!;
  let navCtx: CanvasRenderingContext2D | null = null;

  function renderNav() {
    if (!navCtx || !editor.hasImage) return;
    const nw = navCanvas.width;
    const nh = navCanvas.height;
    navCtx.fillStyle = '#181825';
    navCtx.fillRect(0, 0, nw, nh);

    const scale = Math.min(nw / editor.width, nh / editor.height);
    const dw = editor.width * scale;
    const dh = editor.height * scale;
    const dx = (nw - dw) / 2;
    const dy = (nh - dh) / 2;

    navCtx.fillStyle = '#313244';
    navCtx.fillRect(dx, dy, dw, dh);

    for (const layer of editor.layers) {
      if (!layer.visible) continue;
      navCtx.globalAlpha = layer.opacity;
      navCtx.globalCompositeOperation = layer.blendMode as GlobalCompositeOperation;
      navCtx.drawImage(
        layer.canvas,
        dx + layer.x * scale,
        dy + layer.y * scale,
        layer.width * scale,
        layer.height * scale,
      );
    }
    navCtx.globalAlpha = 1;
    navCtx.globalCompositeOperation = 'source-over';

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
    if (navCanvas && !navCtx) {
      navCtx = navCanvas.getContext('2d');
    }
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
