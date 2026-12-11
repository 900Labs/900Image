<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import LanguageSwitcher from './LanguageSwitcher.svelte';

  let mouseX = $state(0);
  let mouseY = $state(0);

  function onMouseMove(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.tagName === 'CANVAS') {
      const rect = target.getBoundingClientRect();
      const pos = editor.viewport.screenToCanvas(e.clientX - rect.left, e.clientY - rect.top);
      mouseX = Math.round(pos.x);
      mouseY = Math.round(pos.y);
    }
  }
</script>

<svelte:window onmousemove={onMouseMove} />

<footer class="flex shrink-0 items-center gap-3 overflow-x-auto whitespace-nowrap px-3 py-1 bg-surface-dark border-t border-surface-lighter text-xs text-gray-500">
  <span>{editor.width} × {editor.height}px</span>

  <div class="flex items-center gap-1">
    <button class="hover:text-accent px-1" onclick={() => editor.zoomOut()} title="Zoom Out (Ctrl+-)" aria-label="Zoom out">−</button>
    <span class="w-12 text-center">{Math.round(editor.zoom * 100)}%</span>
    <button class="hover:text-accent px-1" onclick={() => editor.zoomIn()} title="Zoom In (Ctrl++)" aria-label="Zoom in">+</button>
    <button class="hover:text-accent px-1" onclick={() => editor.actualSize()} title="Actual Size (Ctrl+0)" aria-label="Actual size">1:1</button>
    <button class="hover:text-accent px-1" onclick={() => editor.fitToScreen()} title="Fit to Screen" aria-label="Fit to screen">Fit</button>
  </div>

  <button
    class="hover:text-accent {editor.showGrid ? 'text-accent' : ''}"
    onclick={() => editor.toggleGrid()}
    title="Toggle Grid (Ctrl+')"
    aria-label="Toggle grid"
  >Grid</button>

  {#if editor.showGrid}
    <input
      type="range"
      min="4"
      max="128"
      value={editor.gridSize}
      oninput={(e) => editor.setGridSize(parseInt((e.target as HTMLInputElement).value))}
      class="w-20"
      title="Grid Size"
      aria-label="Grid size"
    />
    <button
      class="hover:text-accent {editor.snapToGrid ? 'text-accent' : ''}"
      onclick={() => editor.toggleSnapToGrid()}
      title="Snap to Grid"
      aria-label="Toggle snap to grid"
    >Snap</button>
  {/if}

  <div class="flex-1"></div>

  <LanguageSwitcher />
  <span>X: {mouseX} Y: {mouseY}</span>
  <span>{editor.layers.length} {editor.layers.length === 1 ? 'layer' : 'layers'}</span>
  <span class="text-gray-600">900Image — Open Source Image Editor</span>
</footer>
