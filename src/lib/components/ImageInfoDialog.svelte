<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';

  let { onclose }: { onclose: () => void } = $props();
</script>

<div class="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
  <div role="dialog" aria-modal="true" aria-labelledby="image-info-title" tabindex="-1"
    class="bg-surface-light rounded-lg p-6 max-w-sm w-full mx-4 border border-surface-lighter">
    <h2 id="image-info-title" class="text-lg font-semibold mb-4">{i18n.t('imageInfo.title')}</h2>
    <dl class="space-y-2 text-sm">
      <div class="flex justify-between">
        <dt class="text-gray-500">{i18n.t('imageInfo.dimensions')}</dt>
        <dd>{editor.width} × {editor.height}px</dd>
      </div>
      <div class="flex justify-between">
        <dt class="text-gray-500">{i18n.t('imageInfo.pixelCount')}</dt>
        <dd>{(editor.width * editor.height).toLocaleString(i18n.locale)}</dd>
      </div>
      <div class="flex justify-between">
        <dt class="text-gray-500">{i18n.t('imageInfo.colorDepth')}</dt>
        <dd>{i18n.t('imageInfo.rgbaDepth')}</dd>
      </div>
      <div class="flex justify-between">
        <dt class="text-gray-500">{i18n.t('imageInfo.layers')}</dt>
        <dd>{editor.layers.length}</dd>
      </div>
      <div class="flex justify-between">
        <dt class="text-gray-500">{i18n.t('imageInfo.visibleLayers')}</dt>
        <dd>{editor.layers.filter((l) => l.visible).length}</dd>
      </div>
      <div class="flex justify-between">
        <dt class="text-gray-500">{i18n.t('imageInfo.memory')}</dt>
        <dd>{Math.round(editor.layers.reduce((sum, l) => sum + l.width * l.height * 4, 0) / 1024)} KB</dd>
      </div>
      <div class="flex justify-between">
        <dt class="text-gray-500">{i18n.t('status.zoom')}</dt>
        <dd>{Math.round(editor.zoom * 100)}%</dd>
      </div>
    </dl>
    <div class="flex justify-end mt-4">
      <button
        class="px-4 py-2 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover font-medium transition-colors"
        onclick={onclose}
      >{i18n.t('dialog.close')}</button>
    </div>
  </div>
</div>
