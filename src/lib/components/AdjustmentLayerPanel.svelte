<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';
  import type { AdjustmentValues } from '../types';

  const basicSliders: { key: keyof AdjustmentValues; min: number; max: number }[] = [
    { key: 'brightness', min: -100, max: 100 },
    { key: 'contrast', min: -100, max: 100 },
    { key: 'saturation', min: -100, max: 100 },
    { key: 'exposure', min: -100, max: 100 },
  ];

  const advancedSliders: { key: keyof AdjustmentValues; min: number; max: number }[] = [
    { key: 'hue', min: -180, max: 180 },
    { key: 'temperature', min: -100, max: 100 },
    { key: 'vibrance', min: -100, max: 100 },
    { key: 'highlights', min: -100, max: 100 },
    { key: 'shadows', min: -100, max: 100 },
  ];

  let showAdvanced = $state(false);

  function onSlider(key: keyof AdjustmentValues) {
    return (e: Event) => {
      if (!editor.activeLayer?.adjustmentValues) return;
      const newVals = { ...editor.activeLayer.adjustmentValues, [key]: parseInt((e.target as HTMLInputElement).value) };
      editor.setAdjustmentLayerValues(editor.activeLayer.id, newVals);
    };
  }

  function reset() {
    if (!editor.activeLayer) return;
    const zero = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
    editor.setAdjustmentLayerValues(editor.activeLayer.id, zero);
  }
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2 flex items-center justify-between">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('layer.adjustment')}</span>
    <button
      class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400"
      onclick={reset}
    >{i18n.t('adjustments.reset')}</button>
  </div>

  <div class="px-3 pb-3 space-y-2">
    {#if editor.activeLayer?.adjustmentValues}
      {#each basicSliders as s}
        <div>
          <label class="text-xs text-gray-400 flex flex-wrap gap-y-2 justify-between">
            <span>{i18n.t(`adjustments.${s.key}`)}</span>
            <span>{editor.activeLayer.adjustmentValues[s.key]}</span>
            <input
              type="range"
              min={s.min}
              max={s.max}
              value={editor.activeLayer.adjustmentValues[s.key]}
              class="w-full"
              oninput={onSlider(s.key)}
            />
          </label>
        </div>
      {/each}

      <button
        class="text-xs text-gray-500 hover:text-gray-300 transition-colors w-full text-left pt-1"
        onclick={() => showAdvanced = !showAdvanced}
      >
        {showAdvanced ? '▼' : '▶'} {i18n.t('adjustments.advanced')}
      </button>

      {#if showAdvanced}
        {#each advancedSliders as s}
          <div>
            <label class="text-xs text-gray-400 flex flex-wrap gap-y-2 justify-between">
              <span>{i18n.t(`adjustments.${s.key}`)}</span>
              <span>{editor.activeLayer.adjustmentValues[s.key]}</span>
              <input
                type="range"
                min={s.min}
                max={s.max}
                value={editor.activeLayer.adjustmentValues[s.key]}
                class="w-full"
                oninput={onSlider(s.key)}
              />
            </label>
          </div>
        {/each}
      {/if}
    {/if}
  </div>
</div>
