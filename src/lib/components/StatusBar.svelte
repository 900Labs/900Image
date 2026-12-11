<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';
  import LanguageSwitcher from './LanguageSwitcher.svelte';

  let { oninfo }: { oninfo: (trigger: HTMLButtonElement) => void } = $props();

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
  <button class="hover:text-accent" aria-haspopup="dialog" aria-label={i18n.t('imageInfo.title')}
    title={i18n.t('imageInfo.title')} onclick={(event) => oninfo(event.currentTarget)}>{i18n.t('imageInfo.short')}</button>

  <div class="flex items-center gap-1">
    <button class="hover:text-accent px-1" onclick={() => editor.zoomOut()} title={i18n.t('shortcut.hint', { label: i18n.t('status.zoomOut'), shortcut: 'Ctrl+-' })} aria-label={i18n.t('status.zoomOut')}>−</button>
    <span class="w-12 text-center">{Math.round(editor.zoom * 100)}%</span>
    <button class="hover:text-accent px-1" onclick={() => editor.zoomIn()} title={i18n.t('shortcut.hint', { label: i18n.t('status.zoomIn'), shortcut: 'Ctrl++' })} aria-label={i18n.t('status.zoomIn')}>+</button>
    <button class="hover:text-accent px-1" onclick={() => editor.actualSize()} title={i18n.t('shortcut.hint', { label: i18n.t('status.actualSize'), shortcut: 'Ctrl+0' })} aria-label={i18n.t('status.actualSize')}>1:1</button>
    <button class="hover:text-accent px-1" onclick={() => editor.fitToScreen()} title={i18n.t('status.fitScreen')} aria-label={i18n.t('status.fitScreen')}>{i18n.t('status.fit')}</button>
  </div>

  <button
    class="hover:text-accent {editor.showGrid ? 'text-accent' : ''}"
    onclick={() => editor.toggleGrid()}
    title={i18n.t('shortcut.hint', { label: i18n.t('status.toggleGrid'), shortcut: "Ctrl+'" })}
    aria-label={i18n.t('status.toggleGrid')}
  >{i18n.t('status.grid')}</button>

  {#if editor.showGrid}
    <input
      type="range"
      min="4"
      max="128"
      value={editor.gridSize}
      oninput={(e) => editor.setGridSize(parseInt((e.target as HTMLInputElement).value))}
      class="w-20"
      title={i18n.t('status.gridSize')}
      aria-label={i18n.t('status.gridSize')}
    />
    <button
      class="hover:text-accent {editor.snapToGrid ? 'text-accent' : ''}"
      onclick={() => editor.toggleSnapToGrid()}
      title={i18n.t('status.toggleSnap')}
      aria-label={i18n.t('status.toggleSnap')}
    >{i18n.t('status.snap')}</button>
  {/if}

  <div class="flex-1"></div>

  <LanguageSwitcher />
  <span>X: {mouseX} Y: {mouseY}</span>
  <span>{i18n.t('status.layerCount', { count: editor.layers.length })}</span>
  <span class="text-gray-600">{i18n.t('app.openSourceTagline')}</span>
</footer>
