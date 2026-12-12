<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { i18n } from '../utils/i18n.svelte';

  interface Props {
    onclose?: () => void;
  }

  let { onclose }: Props = $props();

  let angle = $state(0);
  let mode = $state<'canvas' | 'layer'>('canvas');
  let previewAngle = $state(0);

  function apply() {
    if (mode === 'canvas') {
      editor.rotateCanvas(angle);
    } else {
      editor.rotateLayer(angle);
    }
    onclose?.();
  }

  function updatePreview() {
    previewAngle = angle;
  }
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60" role="presentation" onclick={() => onclose?.()} onkeydown={(e) => e.key === 'Escape' && onclose?.()}>
  <div class="bg-surface-light rounded-lg shadow-xl p-5 w-80 border border-surface-lighter" role="dialog" aria-modal="true" aria-label={i18n.t('rotate.title')} tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <h2 class="text-sm font-semibold mb-4">{i18n.t('rotate.title')}</h2>

    <div class="flex gap-2 mb-4">
      <button
        class="flex-1 px-3 py-1.5 rounded text-sm transition-colors {mode === 'canvas' ? 'bg-accent text-surface-dark' : 'bg-surface-dark text-gray-400 hover:bg-surface-lighter'}"
        onclick={() => mode = 'canvas'}
        aria-pressed={mode === 'canvas'}
      >{i18n.t('rotate.canvas')}</button>
      <button
        class="flex-1 px-3 py-1.5 rounded text-sm transition-colors {mode === 'layer' ? 'bg-accent text-surface-dark' : 'bg-surface-dark text-gray-400 hover:bg-surface-lighter'}"
        onclick={() => mode = 'layer'}
        aria-pressed={mode === 'layer'}
        disabled={!editor.activeLayer}
      >{i18n.t('rotate.layer')}</button>
    </div>

    <div class="mb-4">
      <div class="flex items-center justify-between mb-1">
        <label for="rotate-angle-input" class="text-xs text-gray-400">{i18n.t('rotate.angle')}</label>
        <input
          id="rotate-angle-input"
          type="number"
          bind:value={angle}
          min="-180"
          max="180"
          step="1"
          oninput={updatePreview}
          class="w-20 bg-surface-dark text-sm rounded px-2 py-1 text-right border border-surface-lighter focus:outline-none focus:border-blue-500"
        />
      </div>
      <input
        id="rotate-angle"
        type="range"
        min="-180"
        max="180"
        step="1"
        bind:value={angle}
        oninput={updatePreview}
        class="w-full"
        aria-label={i18n.t('rotate.angle')}
      />
      <div class="flex justify-between text-[10px] text-gray-600 mt-0.5">
        <span>-180°</span>
        <span>0°</span>
        <span>180°</span>
      </div>
    </div>

    <div class="flex gap-2 mb-4">
      <button class="flex-1 px-2 py-1 rounded bg-surface-dark text-xs hover:bg-surface-lighter text-gray-400" onclick={() => angle = -90}>-90°</button>
      <button class="flex-1 px-2 py-1 rounded bg-surface-dark text-xs hover:bg-surface-lighter text-gray-400" onclick={() => angle = 0}>0°</button>
      <button class="flex-1 px-2 py-1 rounded bg-surface-dark text-xs hover:bg-surface-lighter text-gray-400" onclick={() => angle = 90}>90°</button>
      <button class="flex-1 px-2 py-1 rounded bg-surface-dark text-xs hover:bg-surface-lighter text-gray-400" onclick={() => angle = 180}>180°</button>
    </div>

    <div class="flex gap-2 justify-end">
      <button class="px-4 py-1.5 rounded text-sm bg-surface-dark hover:bg-surface-lighter text-gray-400" onclick={() => onclose?.()}>{i18n.t('dialog.cancel')}</button>
      <button
        class="px-4 py-1.5 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover font-medium disabled:opacity-30"
        onclick={apply}
        disabled={angle === 0}
      >{i18n.t('adjustments.commit')}</button>
    </div>
  </div>
</div>
