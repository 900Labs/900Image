<script lang="ts">
  import { onDestroy } from 'svelte';
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';
  import { supportsCanvasWebP, WEBP_UNAVAILABLE_MESSAGE } from '../utils/canvas-encoder';
  import { localizeDiagnostic } from '../utils/diagnostics';
  import { exportImage, downloadBlob, getExtension } from '../utils/export';
  import type { ExportFormat } from '../utils/export';
  import { toast } from '../stores/toast.svelte';
  import { getErrorMessage } from '../utils/limits';

  interface Props { onclose?: () => void; }
  let { onclose }: Props = $props();
  const supportsWebP = supportsCanvasWebP();

  let format = $state<ExportFormat>('png');
  let quality = $state(90);
  let flatten = $state(true);
  let resizeEnabled = $state(false);
  let resizeWidth = $state(0);
  let resizeHeight = $state(0);
  let aspectLock = $state(true);
  let filename = $state('export');

  let sourceWidth = $derived(!flatten && editor.activeLayer ? editor.activeLayer.width : editor.width);
  let sourceHeight = $derived(!flatten && editor.activeLayer ? editor.activeLayer.height : editor.height);
  let sourceRatio = $derived(sourceHeight > 0 ? sourceWidth / sourceHeight : 0);

  $effect(() => {
    resizeWidth = sourceWidth;
    resizeHeight = sourceHeight;
  });

  function onWidthChange() {
    if (aspectLock && sourceRatio > 0 && resizeWidth > 0) {
      resizeHeight = Math.max(1, Math.round(resizeWidth / sourceRatio));
    }
  }

  function onHeightChange() {
    if (aspectLock && sourceRatio > 0 && resizeHeight > 0) {
      resizeWidth = Math.max(1, Math.round(resizeHeight * sourceRatio));
    }
  }

  function setFormat(f: ExportFormat) {
    format = f;
  }

  const lifetime = new AbortController();
  onDestroy(() => lifetime.abort());
  let exporting = $state(false);

  async function doExport() {
    if (exporting) return;
    const exportFormat = format;
    const exportFilename = filename || 'export';
    exporting = true;
    try {
      const blob = await exportImage(
        editor.layers,
        editor.width,
        editor.height,
        {
          format: exportFormat,
          quality,
          flatten,
          activeLayer: editor.activeLayer,
          resizeWidth: resizeEnabled ? resizeWidth : null,
          resizeHeight: resizeEnabled ? resizeHeight : null,
        },
      );
      await downloadBlob(blob, `${exportFilename}.${getExtension(exportFormat)}`, lifetime.signal);
      if (lifetime.signal.aborted) return;
      toast.success(i18n.t('toast.exportComplete'));
      onclose?.();
    } catch (error) {
      if (lifetime.signal.aborted) return;
      toast.error(i18n.t('toast.exportFailedDetail', { detail: getErrorMessage(error) }));
    } finally {
      exporting = false;
    }
  }
</script>

<div class="fixed inset-0 bg-black/50 flex items-center justify-center z-50" role="presentation" onclick={() => onclose?.()} onkeydown={(e) => e.key === 'Escape' && onclose?.()}>
  <div class="bg-surface-light rounded-lg p-6 w-96 shadow-2xl" role="dialog" aria-modal="true" aria-label={i18n.t('export.title')} tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <h2 class="text-lg font-semibold mb-4">{i18n.t('export.title')}</h2>

    <div class="space-y-4">
      <div>
        <label class="text-xs text-gray-500 block mb-1">
          {i18n.t('export.filename')}
          <input
            bind:value={filename}
            class="w-full bg-surface-dark px-3 py-2 rounded text-sm outline-none border border-surface-lighter focus:border-accent mt-1"
            placeholder={i18n.t('export.filename')}
          />
        </label>
      </div>

      <div>
        <span class="text-xs text-gray-500 block mb-1">{i18n.t('export.format')}</span>
        <div class="flex gap-2">
          {#each ['png', 'jpeg', 'webp'] as f}
            <button
              class="flex-1 px-3 py-2 rounded text-sm transition-colors disabled:opacity-50 {format === f ? 'bg-accent text-surface-dark font-medium' : 'bg-surface-dark hover:bg-surface-lighter text-gray-400'}"
              onclick={() => setFormat(f as ExportFormat)}
              disabled={f === 'webp' && !supportsWebP}
              aria-pressed={format === f}
              aria-describedby={f === 'webp' && !supportsWebP ? 'export-webp-note' : undefined}
            >
              {f.toUpperCase()}
            </button>
          {/each}
        </div>
        {#if !supportsWebP}
          <p id="export-webp-note" class="mt-2 text-xs text-gray-400">{localizeDiagnostic(WEBP_UNAVAILABLE_MESSAGE, i18n.locale)}</p>
        {/if}
      </div>

      {#if format !== 'png'}
        <div>
          <label class="text-xs text-gray-500 block mb-1">
            {i18n.t('export.qualityValue', { value: quality })}
            <input type="range" min="1" max="100" bind:value={quality} aria-label={i18n.t('export.quality')} class="w-full mt-1" />
          </label>
        </div>
      {/if}

      <div>
        <label class="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" bind:checked={flatten} class="accent-accent" />
          {i18n.t('layer.flatten')}
        </label>
      </div>

      <div>
        <label class="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" bind:checked={resizeEnabled} class="accent-accent" />
          {i18n.t('export.resizeOnExport')}
        </label>
        {#if resizeEnabled}
          <div class="flex items-center gap-2 mt-2">
            <input
              type="number"
              bind:value={resizeWidth}
              oninput={onWidthChange}
              class="w-20 bg-surface-dark px-2 py-1 rounded text-sm outline-none"
              placeholder={i18n.t('dialog.width')}
              aria-label={i18n.t('dialog.width')}
            />
            <span class="text-gray-500">x</span>
            <input
              type="number"
              bind:value={resizeHeight}
              oninput={onHeightChange}
              class="w-20 bg-surface-dark px-2 py-1 rounded text-sm outline-none"
              placeholder={i18n.t('dialog.height')}
              aria-label={i18n.t('dialog.height')}
            />
            <button
              class="px-2 py-1 text-xs rounded hover:bg-surface-lighter {aspectLock ? 'text-accent' : 'text-gray-500'}"
              onclick={() => aspectLock = !aspectLock}
              title={i18n.t('dialog.lockAspect')}
              aria-pressed={aspectLock}
            >
              {i18n.t(aspectLock ? 'dialog.locked' : 'dialog.unlocked')}
            </button>
            <span class="text-xs text-gray-600">px</span>
          </div>
        {/if}
      </div>
    </div>

    <div class="flex gap-2 mt-6">
      <button class="flex-1 px-4 py-2 rounded bg-surface-dark hover:bg-surface-lighter text-gray-400 text-sm" onclick={() => onclose?.()}>
        {i18n.t('dialog.cancel')}
      </button>
      <button class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover font-medium text-sm aria-disabled:opacity-50" onclick={doExport} aria-disabled={exporting}>
        {i18n.t(exporting ? 'export.exporting' : 'action.export')}
      </button>
    </div>
  </div>
</div>
