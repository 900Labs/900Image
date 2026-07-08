<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { flattenToCanvas } from '../canvas/renderer';
  import { printImage } from '../utils/print';
  import { toast } from '../stores/toast.svelte';
  import { getErrorMessage } from '../utils/limits';

  let { onclose }: { onclose: () => void } = $props();

  type PaperSize = 'a4' | 'a3' | 'letter' | 'legal' | 'a5';
  type Orientation = 'portrait' | 'landscape';
  type FitMode = 'contain' | 'cover' | 'actual';

  const paperSizes: Record<PaperSize, { w: number; h: number; label: string }> = {
    a4: { w: 210, h: 297, label: 'A4 (210×297mm)' },
    a3: { w: 297, h: 420, label: 'A3 (297×420mm)' },
    letter: { w: 216, h: 279, label: 'Letter (8.5×11in)' },
    legal: { w: 216, h: 356, label: 'Legal (8.5×14in)' },
    a5: { w: 148, h: 210, label: 'A5 (148×210mm)' },
  };

  let paperSize = $state<PaperSize>('a4');
  let orientation = $state<Orientation>('portrait');
  let fitMode = $state<FitMode>('contain');
  let margin = $state(10);
  let showPreview = $state(true);

  let previewUrl = $state('');

  $effect(() => {
    if (!editor.hasImage) return;
    const canvas = flattenToCanvas(editor.layers, editor.width, editor.height);
    previewUrl = canvas.toDataURL();
  });

  function handlePrint() {
    try {
      printImage(editor.layers, editor.width, editor.height, paperSize, orientation, fitMode, margin);
    } catch (error) {
      toast.error(`Print failed: ${getErrorMessage(error)}`);
    }
  }
</script>

<div
  class="fixed inset-0 bg-black/60 flex items-center justify-center z-50"
  onclick={onclose}
  onkeydown={(e) => e.key === 'Escape' && onclose()}
  role="presentation"
>
  <div
    class="bg-surface-light rounded-lg shadow-xl w-full max-w-lg max-h-[85vh] overflow-y-auto p-5"
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => e.stopPropagation()}
    role="dialog"
    aria-label="Print"
    tabindex="-1"
  >
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-semibold">Print</h2>
      <button class="text-gray-400 hover:text-gray-200 text-xl" onclick={onclose}>✕</button>
    </div>

    {#if !editor.hasImage}
      <p class="text-sm text-gray-500 text-center py-8">No image to print</p>
    {:else}
      <div class="space-y-4">
        <div>
          <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-1">Paper Size</span>
          <select bind:value={paperSize} class="w-full bg-surface-dark text-sm px-2 py-1.5 rounded">
            {#each Object.entries(paperSizes) as [key, val]}
              <option value={key}>{val.label}</option>
            {/each}
          </select>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-1">Orientation</span>
            <select bind:value={orientation} class="w-full bg-surface-dark text-sm px-2 py-1.5 rounded">
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </div>
          <div>
            <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-1">Fit</span>
            <select bind:value={fitMode} class="w-full bg-surface-dark text-sm px-2 py-1.5 rounded">
              <option value="contain">Contain</option>
              <option value="cover">Cover</option>
              <option value="actual">Actual Size</option>
            </select>
          </div>
        </div>

        <div>
          <label class="text-xs text-gray-500 flex justify-between">
            <span>Margin</span>
            <span>{margin}mm</span>
            <input type="range" min="0" max="50" bind:value={margin} class="w-full" />
          </label>
        </div>

        {#if showPreview && previewUrl}
          <div class="border-t border-surface-lighter pt-4">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">Preview</span>
              <button class="text-xs text-gray-500 hover:text-gray-300" onclick={() => showPreview = !showPreview}>
                {showPreview ? 'Hide' : 'Show'}
              </button>
            </div>
            <div class="bg-white rounded p-2 flex items-center justify-center" style="min-height: 200px;">
              <img
                src={previewUrl}
                alt="Print preview"
                class="max-h-48"
                style={fitMode === 'cover' ? 'object-fit: cover; width: 100%; height: 192px;' : 'object-fit: contain; max-width: 100%; max-height: 192px;'}
              />
            </div>
          </div>
        {:else}
          <button class="text-xs text-gray-500 hover:text-gray-300" onclick={() => showPreview = true}>
            ▶ Show Preview
          </button>
        {/if}

        <div class="flex gap-2 pt-2">
          <button
            class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover text-sm font-medium"
            onclick={handlePrint}
          >Print</button>
          <button
            class="px-4 py-2 rounded hover:bg-surface-lighter text-gray-400 text-sm"
            onclick={onclose}
          >Cancel</button>
        </div>
      </div>
    {/if}
  </div>
</div>
