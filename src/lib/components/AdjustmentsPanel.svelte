<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { onDestroy } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import type { AdjustmentValues, Layer } from '../types';

  let vals = $state<AdjustmentValues>({
    brightness: 0, contrast: 0, saturation: 0,
    hue: 0, temperature: 0, vibrance: 0,
    exposure: 0, highlights: 0, shadows: 0,
  });

  let showAdvanced = $state(false);
  let liveAdjustRaf = 0;
  let pendingLiveValues: AdjustmentValues | null = null;
  let pendingLayer: Layer | null = null;
  let previousLayerId = editor.activeLayerId;
  let previousTool = editor.tool;

  $effect(() => {
    const layerId = editor.activeLayerId;
    const tool = editor.tool;
    if (layerId !== previousLayerId || tool !== previousTool) {
      cancelLiveAdjustments();
      vals = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
      previousLayerId = layerId;
      previousTool = tool;
    }
  });

  function update(key: keyof AdjustmentValues, value: number) {
    vals[key] = value;
    editor.adjustments = { ...vals };
    scheduleLiveAdjustments(vals);
  }

  function onSlider(key: keyof AdjustmentValues) {
    return (e: Event) => update(key, parseInt((e.target as HTMLInputElement).value));
  }

  function reset() {
    cancelLiveAdjustments();
    vals = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
    editor.resetAdjustments();
  }

  function commit() {
    const hasChanges = Object.values(vals).some((v) => v !== 0);
    if (hasChanges) {
      flushLiveAdjustments();
      editor.commitAdjustments();
    }
    vals = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
  }

  function scheduleLiveAdjustments(nextValues: AdjustmentValues) {
    pendingLiveValues = { ...nextValues };
    pendingLayer = editor.activeLayer;
    editor.setAdjustmentUpdatePending(true);
    if (liveAdjustRaf) return;
    liveAdjustRaf = requestAnimationFrame(() => {
      const values = pendingLiveValues;
      const layer = pendingLayer;
      pendingLiveValues = null;
      pendingLayer = null;
      liveAdjustRaf = 0;
      editor.setAdjustmentUpdatePending(false);
      if (values && layer === editor.activeLayer) editor.applyAdjustmentsLive(values);
    });
  }

  function flushLiveAdjustments() {
    if (!pendingLiveValues) return;
    const values = pendingLiveValues;
    const layer = pendingLayer;
    cancelLiveAdjustments();
    if (layer === editor.activeLayer) editor.applyAdjustmentsLive(values);
  }

  function cancelLiveAdjustments() {
    if (liveAdjustRaf) {
      cancelAnimationFrame(liveAdjustRaf);
      liveAdjustRaf = 0;
    }
    pendingLiveValues = null;
    pendingLayer = null;
    editor.setAdjustmentUpdatePending(false);
  }

  editor.registerAdjustmentUpdateFlusher(flushLiveAdjustments);
  onDestroy(() => {
    cancelLiveAdjustments();
    editor.registerAdjustmentUpdateFlusher(null);
  });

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
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2 flex items-center justify-between">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('adjustments.title')}</span>
    <div class="flex gap-1">
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={reset}
        disabled={!editor.activeLayer}
      >{i18n.t('adjustments.reset')}</button>
      <button
        class="px-2 py-0.5 rounded text-xs bg-accent text-surface-dark hover:bg-accent-hover disabled:opacity-30"
        onclick={commit}
        disabled={!editor.activeLayer}
      >{i18n.t('adjustments.commit')}</button>
    </div>
  </div>

  <div class="px-3 pb-3 space-y-2">
    {#each basicSliders as s}
      <div>
        <label class="text-xs text-gray-400 flex flex-wrap gap-y-2 justify-between">
          <span>{i18n.t(`adjustments.${s.key}`)}</span>
          <span aria-hidden="true">{vals[s.key]}</span>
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
      class="text-xs text-gray-500 hover:text-gray-300 transition-colors w-full text-start pt-1"
      aria-expanded={showAdvanced}
      aria-controls={showAdvanced ? 'pixel-adjustments-advanced' : undefined}
      onclick={() => showAdvanced = !showAdvanced}
    >
      <span aria-hidden="true">{showAdvanced ? '▼' : '▶'}</span> {i18n.t('adjustments.advanced')}
    </button>

    {#if showAdvanced}
      <div id="pixel-adjustments-advanced" class="space-y-2">
        {#each advancedSliders as s}
          <div>
            <label class="text-xs text-gray-400 flex flex-wrap gap-y-2 justify-between">
              <span>{i18n.t(`adjustments.${s.key}`)}</span>
              <span aria-hidden="true">{vals[s.key]}</span>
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
      </div>
    {/if}
  </div>
</div>
