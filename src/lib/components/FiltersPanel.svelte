<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { FILTER_PRESETS } from '../filters/presets';
  import { toast } from '../stores/toast.svelte';
  import { i18n } from '../utils/i18n.svelte';

  let thumbnails = $state<Record<string, string>>({});
  const THUMB_SIZE = 64;
  let cachedCanvas: HTMLCanvasElement | null = null;
  let cachedRevision = -1;

  function generateThumbnails() {
    const layer = editor.activeLayer;
    if (!layer) {
      thumbnails = {};
      cachedCanvas = null;
      cachedRevision = -1;
      return;
    }

    if (cachedCanvas === layer.canvas && cachedRevision === layer.revision) {
      return;
    }

    cachedCanvas = layer.canvas;
    cachedRevision = layer.revision;

    const thumbCanvas = document.createElement('canvas');
    const scale = Math.min(THUMB_SIZE / layer.width, THUMB_SIZE / layer.height, 1);
    const tw = Math.max(1, Math.round(layer.width * scale));
    const th = Math.max(1, Math.round(layer.height * scale));
    thumbCanvas.width = tw;
    thumbCanvas.height = th;
    const thumbCtx = thumbCanvas.getContext('2d')!;
    thumbCtx.drawImage(layer.canvas, 0, 0, tw, th);

    const baseData = thumbCtx.getImageData(0, 0, tw, th);
    const result: Record<string, string> = {};

    for (const filter of FILTER_PRESETS) {
      const data = new Uint8ClampedArray(baseData.data);
      filter.apply(data, tw, th);
      const filtered = new ImageData(data, tw, th);
      thumbCtx.putImageData(filtered, 0, 0);
      result[filter.id] = thumbCanvas.toDataURL();
    }

    thumbnails = result;
  }

  async function applyFilter(filterId: string) {
    try {
      if (await editor.applyFilterPreset(filterId) === 'discarded') {
        toast.info(i18n.t('filters.discarded'));
      }
    } catch {
      toast.error(i18n.t('filters.failed'));
    }
  }

  $effect(generateThumbnails);
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('filters.title')}</span>
    <div role="status" class="text-xs text-gray-400">
      {#if editor.pendingFilter}
        {i18n.t('filters.applying', { filter: i18n.t(`filters.${editor.pendingFilter}`) })}
      {/if}
    </div>
  </div>
  <div class="px-3 pb-3 grid grid-cols-3 gap-1.5">
    {#each FILTER_PRESETS as filter}
      {@const name = i18n.t(`filters.${filter.id}`)}
      <button
        class="rounded bg-surface-dark hover:bg-surface-lighter transition-colors disabled:opacity-30 overflow-hidden flex flex-col items-center gap-1 py-1"
        onclick={() => applyFilter(filter.id)}
        disabled={!editor.canApplyFilter}
        title={name}
      >
        {#if thumbnails[filter.id]}
          <img src={thumbnails[filter.id]} alt="" class="w-14 h-14 rounded object-cover" />
        {:else}
          <div class="w-14 h-14 rounded bg-surface-dark"></div>
        {/if}
        <span class="text-[10px] text-gray-400 text-center leading-tight">{name}</span>
      </button>
    {/each}
  </div>
</div>
