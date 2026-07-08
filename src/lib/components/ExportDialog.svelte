<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { exportImage, downloadBlob, getExtension } from '../utils/export';
  import type { ExportFormat } from '../utils/export';
  import { toast } from '../stores/toast.svelte';
  import { getErrorMessage } from '../utils/limits';

  interface Props { onclose?: () => void; }
  let { onclose }: Props = $props();

  let format = $state<ExportFormat>('png');
  let quality = $state(90);
  let flatten = $state(true);
  let resizeEnabled = $state(false);
  let resizeWidth = $state(0);
  let resizeHeight = $state(0);
  let aspectLock = $state(true);
  let filename = $state('export');

  let originalRatio = 0;

  $effect(() => {
    if (editor.width > 0 && editor.height > 0) {
      originalRatio = editor.width / editor.height;
      if (resizeWidth === 0) resizeWidth = editor.width;
      if (resizeHeight === 0) resizeHeight = editor.height;
    }
  });

  function onWidthChange() {
    if (aspectLock && originalRatio > 0) {
      resizeHeight = Math.round(resizeWidth / originalRatio);
    }
  }

  function onHeightChange() {
    if (aspectLock && originalRatio > 0) {
      resizeWidth = Math.round(resizeHeight * originalRatio);
    }
  }

  function setFormat(f: ExportFormat) {
    format = f;
  }

  let exporting = $state(false);

  async function doExport() {
    if (exporting) return;
    exporting = true;
    try {
      const blob = await exportImage(
        editor.layers,
        editor.width,
        editor.height,
        {
          format,
          quality,
          flatten,
          activeLayer: editor.activeLayer,
          resizeWidth: resizeEnabled ? resizeWidth : null,
          resizeHeight: resizeEnabled ? resizeHeight : null,
        },
      );
      downloadBlob(blob, `${filename || 'export'}.${getExtension(format)}`);
      toast.success('Export complete');
      onclose?.();
    } catch (error) {
      toast.error(`Export failed: ${getErrorMessage(error)}`);
    } finally {
      exporting = false;
    }
  }
</script>

<div class="fixed inset-0 bg-black/50 flex items-center justify-center z-50" role="presentation" onclick={() => onclose?.()} onkeydown={(e) => e.key === 'Escape' && onclose?.()}>
  <div class="bg-surface-light rounded-lg p-6 w-96 shadow-2xl" role="dialog" aria-label="Export Image" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <h2 class="text-lg font-semibold mb-4">Export Image</h2>

    <div class="space-y-4">
      <div>
        <label class="text-xs text-gray-500 block mb-1">
          Filename
          <input
            bind:value={filename}
            class="w-full bg-surface-dark px-3 py-2 rounded text-sm outline-none border border-surface-lighter focus:border-accent mt-1"
            placeholder="export"
          />
        </label>
      </div>

      <div>
        <span class="text-xs text-gray-500 block mb-1">Format</span>
        <div class="flex gap-2">
          {#each ['png', 'jpeg', 'webp'] as f}
            <button
              class="flex-1 px-3 py-2 rounded text-sm transition-colors {format === f ? 'bg-accent text-surface-dark font-medium' : 'bg-surface-dark hover:bg-surface-lighter text-gray-400'}"
              onclick={() => setFormat(f as ExportFormat)}
            >
              {f.toUpperCase()}
            </button>
          {/each}
        </div>
      </div>

      {#if format !== 'png'}
        <div>
          <label class="text-xs text-gray-500 block mb-1">
            Quality: {quality}%
            <input type="range" min="1" max="100" bind:value={quality} class="w-full mt-1" />
          </label>
        </div>
      {/if}

      <div>
        <label class="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" bind:checked={flatten} class="accent-accent" />
          Flatten all layers
        </label>
      </div>

      <div>
        <label class="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" bind:checked={resizeEnabled} class="accent-accent" />
          Resize on export
        </label>
        {#if resizeEnabled}
          <div class="flex items-center gap-2 mt-2">
            <input
              type="number"
              bind:value={resizeWidth}
              oninput={onWidthChange}
              class="w-20 bg-surface-dark px-2 py-1 rounded text-sm outline-none"
              placeholder="Width"
            />
            <span class="text-gray-500">x</span>
            <input
              type="number"
              bind:value={resizeHeight}
              oninput={onHeightChange}
              class="w-20 bg-surface-dark px-2 py-1 rounded text-sm outline-none"
              placeholder="Height"
            />
            <button
              class="px-2 py-1 text-xs rounded hover:bg-surface-lighter {aspectLock ? 'text-accent' : 'text-gray-500'}"
              onclick={() => aspectLock = !aspectLock}
              title="Lock aspect ratio"
            >
              {aspectLock ? 'Lock' : 'Free'}
            </button>
            <span class="text-xs text-gray-600">px</span>
          </div>
        {/if}
      </div>
    </div>

    <div class="flex gap-2 mt-6">
      <button class="flex-1 px-4 py-2 rounded bg-surface-dark hover:bg-surface-lighter text-gray-400 text-sm" onclick={() => onclose?.()}>
        Cancel
      </button>
      <button class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover font-medium text-sm disabled:opacity-50" onclick={doExport} disabled={exporting}>
        {exporting ? 'Exporting...' : 'Export'}
      </button>
    </div>
  </div>
</div>
