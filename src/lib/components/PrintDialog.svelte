<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';
  import { flattenToCanvas } from '../canvas/renderer';
  import { printImage } from '../utils/print';
  import { toast } from '../stores/toast.svelte';
  import { getErrorMessage } from '../utils/limits';

  let { onclose }: { onclose: () => void } = $props();

  type PaperSize = 'a4' | 'a3' | 'letter' | 'legal' | 'a5';
  type Orientation = 'portrait' | 'landscape';
  type FitMode = 'contain' | 'cover' | 'actual';

  const paperSizes: Record<PaperSize, string> = {
    a4: 'A4 (210×297mm)',
    a3: 'A3 (297×420mm)',
    letter: '8.5×11 in',
    legal: '8.5×14 in',
    a5: 'A5 (148×210mm)',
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
      printImage(
        editor.layers, editor.width, editor.height, paperSize, orientation, fitMode, margin,
        `${i18n.t('print.title')} - 900Image`,
      );
    } catch (error) {
      toast.error(i18n.t('toast.printFailed', { detail: getErrorMessage(error) }));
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
    aria-modal="true"
    aria-label={i18n.t('print.title')}
    tabindex="-1"
  >
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-semibold">{i18n.t('print.title')}</h2>
      <button class="text-gray-400 hover:text-gray-200 text-xl" onclick={onclose} aria-label={i18n.t('dialog.close')}>✕</button>
    </div>

    {#if !editor.hasImage}
      <p class="text-sm text-gray-500 text-center py-8">{i18n.t('print.empty')}</p>
    {:else}
      <div class="space-y-4">
        <div>
          <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-1">{i18n.t('print.paperSize')}</span>
          <select data-dialog-focus bind:value={paperSize} aria-label={i18n.t('print.paperSize')} class="w-full bg-surface-dark text-sm px-2 py-1.5 rounded">
            {#each Object.entries(paperSizes) as [key, size]}
              <option value={key}>{key === 'letter' || key === 'legal' ? i18n.t(`print.${key}`, { size }) : size}</option>
            {/each}
          </select>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-1">{i18n.t('print.orientation')}</span>
            <select bind:value={orientation} aria-label={i18n.t('print.orientation')} class="w-full bg-surface-dark text-sm px-2 py-1.5 rounded">
              <option value="portrait">{i18n.t('print.portrait')}</option>
              <option value="landscape">{i18n.t('print.landscape')}</option>
            </select>
          </div>
          <div>
            <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-1">{i18n.t('print.fit')}</span>
            <select bind:value={fitMode} aria-label={i18n.t('print.fit')} class="w-full bg-surface-dark text-sm px-2 py-1.5 rounded">
              <option value="contain">{i18n.t('print.contain')}</option>
              <option value="cover">{i18n.t('print.cover')}</option>
              <option value="actual">{i18n.t('status.actualSize')}</option>
            </select>
          </div>
        </div>

        <div>
          <label class="text-xs text-gray-500 flex justify-between">
            <span>{i18n.t('print.margin')}</span>
            <span aria-hidden="true">{margin}mm</span>
            <input type="range" min="0" max="50" bind:value={margin} aria-valuetext={`${margin} mm`} class="w-full" />
          </label>
        </div>

        {#if previewUrl}
          <div class:border-t={showPreview} class:border-surface-lighter={showPreview} class:pt-4={showPreview}>
            <div class="flex items-center justify-between mb-2">
              {#if showPreview}
                <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('print.preview')}</span>
              {/if}
              <button class="text-xs text-gray-500 hover:text-gray-300" onclick={() => showPreview = !showPreview}
                aria-controls="print-preview-image" aria-expanded={showPreview}>
                {#if !showPreview}<span aria-hidden="true">▶ </span>{/if}
                {i18n.t(showPreview ? 'print.hidePreview' : 'print.showPreview')}
              </button>
            </div>
            <div id="print-preview-image" hidden={!showPreview} class="bg-white rounded p-2 items-center justify-center"
              class:flex={showPreview} style="min-height: 200px;">
              <img
                src={previewUrl}
                alt={i18n.t('print.preview')}
                class="max-h-48"
                style={fitMode === 'cover' ? 'object-fit: cover; width: 100%; height: 192px;' : 'object-fit: contain; max-width: 100%; max-height: 192px;'}
              />
            </div>
          </div>
        {/if}

        <div class="flex gap-2 pt-2">
          <button
            class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover text-sm font-medium"
            onclick={handlePrint}
          >{i18n.t('print.title')}</button>
          <button
            class="px-4 py-2 rounded hover:bg-surface-lighter text-gray-400 text-sm"
            onclick={onclose}
          >{i18n.t('dialog.cancel')}</button>
        </div>
      </div>
    {/if}
  </div>
</div>
