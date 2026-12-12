<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { formatShortcut } from '../utils/shortcuts';
  import { editor } from '../stores/editor.svelte';
  import LanguageSwitcher from './LanguageSwitcher.svelte';

  let { oninfo, toolShortcuts, onshortcuts }: {
    oninfo: (trigger: HTMLButtonElement) => void;
    toolShortcuts: boolean;
    onshortcuts: (enabled: boolean) => void;
  } = $props();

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
  <button class="hover:text-accent" aria-haspopup="dialog"
    onclick={(event) => oninfo(event.currentTarget)}>{i18n.t('imageInfo.title')}</button>

  <div class="flex items-center gap-1">
    <button class="hover:text-accent px-1" onclick={() => editor.zoomOut()} title={i18n.t('shortcut.hint', { label: i18n.t('status.zoomOut'), shortcut: formatShortcut('Ctrl+-') })} aria-label={i18n.t('status.zoomOut')}>−</button>
    <span class="w-12 text-center">{Math.round(editor.zoom * 100)}%</span>
    <button class="hover:text-accent px-1" onclick={() => editor.zoomIn()} title={i18n.t('shortcut.hint', { label: i18n.t('status.zoomIn'), shortcut: formatShortcut('Ctrl++') })} aria-label={i18n.t('status.zoomIn')}>+</button>
    <button class="hover:text-accent px-1" onclick={() => editor.actualSize()}
      aria-label="1:1 {i18n.t('status.actualSize')}"
      title={i18n.t('shortcut.hint', { label: i18n.t('status.actualSize'), shortcut: formatShortcut('Ctrl+0') })}>1:1</button>
    <button class="hover:text-accent px-1" onclick={() => editor.fitToScreen()} title={i18n.t('status.fitScreen')} aria-label={i18n.t('status.fitScreen')}>{i18n.t('status.fit')}</button>
  </div>

  <button
    class="hover:text-accent {editor.showGrid ? 'text-accent' : ''}"
    onclick={() => editor.toggleGrid()}
    title={i18n.t('shortcut.hint', { label: i18n.t('status.toggleGrid'), shortcut: formatShortcut("Ctrl+'") })}
    aria-label={i18n.t('status.toggleGrid')}
    aria-pressed={editor.showGrid}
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
      aria-pressed={editor.snapToGrid}
    >{i18n.t('status.snap')}</button>
  {/if}

  <div class="flex-1"></div>

  <LanguageSwitcher />
  <label class="flex items-center gap-1.5 cursor-pointer text-gray-300">
    <input type="checkbox" checked={toolShortcuts} onchange={(e) => onshortcuts(e.currentTarget.checked)} />
    {i18n.t('shortcut.singleLetter')}
  </label>
  <span>X: {mouseX} Y: {mouseY}</span>
  <span>{i18n.t('status.layerCount', { count: editor.layers.length })}</span>
  <span class="text-gray-600">{i18n.t('app.openSourceTagline')}</span>
</footer>
