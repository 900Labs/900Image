<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import type { AdjustmentValues } from '../types';

  let vals = $state<AdjustmentValues>({
    brightness: 0, contrast: 0, saturation: 0,
    hue: 0, temperature: 0, vibrance: 0,
    exposure: 0, highlights: 0, shadows: 0,
  });

  let showAdvanced = $state(false);

  function update(key: keyof AdjustmentValues, value: number) {
    vals[key] = value;
    editor.adjustments = { ...vals };
    editor.applyAdjustmentsLive(vals);
  }

  function onSlider(key: keyof AdjustmentValues) {
    return (e: Event) => update(key, parseInt((e.target as HTMLInputElement).value));
  }

  function reset() {
    vals = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
    editor.resetAdjustments();
  }

  function commit() {
    const hasChanges = Object.values(vals).some((v) => v !== 0);
    if (hasChanges) {
      editor.commitAdjustments();
    }
    vals = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
  }

  const basicSliders: { key: keyof AdjustmentValues; label: string; min: number; max: number }[] = [
    { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
    { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
    { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
    { key: 'exposure', label: 'Exposure', min: -100, max: 100 },
  ];

  const advancedSliders: { key: keyof AdjustmentValues; label: string; min: number; max: number }[] = [
    { key: 'hue', label: 'Hue', min: -180, max: 180 },
    { key: 'temperature', label: 'Temperature', min: -100, max: 100 },
    { key: 'vibrance', label: 'Vibrance', min: -100, max: 100 },
    { key: 'highlights', label: 'Highlights', min: -100, max: 100 },
    { key: 'shadows', label: 'Shadows', min: -100, max: 100 },
  ];
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2 flex items-center justify-between">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">Adjustments</span>
    <div class="flex gap-1">
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={reset}
        disabled={!editor.activeLayer}
      >Reset</button>
      <button
        class="px-2 py-0.5 rounded text-xs bg-accent text-surface-dark hover:bg-accent-hover disabled:opacity-30"
        onclick={commit}
        disabled={!editor.activeLayer}
      >Apply</button>
    </div>
  </div>

  <div class="px-3 pb-3 space-y-2">
    {#each basicSliders as s}
      <div>
        <label class="text-xs text-gray-500 flex justify-between">
          <span>{s.label}</span>
          <span>{vals[s.key]}</span>
          <input
            type="range"
            min={s.min}
            max={s.max}
            value={vals[s.key]}
            class="w-full"
            oninput={onSlider(s.key)}
            disabled={!editor.activeLayer}
          />
        </label>
      </div>
    {/each}

    <button
      class="text-xs text-gray-500 hover:text-gray-300 transition-colors w-full text-left pt-1"
      onclick={() => showAdvanced = !showAdvanced}
    >
      {showAdvanced ? '▼' : '▶'} Advanced
    </button>

    {#if showAdvanced}
      {#each advancedSliders as s}
        <div>
          <label class="text-xs text-gray-500 flex justify-between">
            <span>{s.label}</span>
            <span>{vals[s.key]}</span>
            <input
              type="range"
              min={s.min}
              max={s.max}
              value={vals[s.key]}
              class="w-full"
              oninput={onSlider(s.key)}
              disabled={!editor.activeLayer}
            />
          </label>
        </div>
      {/each}
    {/if}
  </div>
</div>
