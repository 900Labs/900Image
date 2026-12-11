<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { i18n } from '../utils/i18n.svelte';
</script>

<div class="border-t border-surface-lighter px-3 py-2 space-y-3">
  <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('tool.gradient')}</h2>

  <div class="grid grid-cols-2 gap-3">
    <label class="flex flex-col gap-1 text-xs text-gray-400">
      {i18n.t('gradient.startColor')}
      <input type="color" bind:value={editor.gradientStartColor} class="w-full h-8 rounded cursor-pointer bg-transparent border border-surface-lighter" />
    </label>
    <label class="flex flex-col gap-1 text-xs text-gray-400">
      {i18n.t('gradient.endColor')}
      <input type="color" bind:value={editor.gradientEndColor} class="w-full h-8 rounded cursor-pointer bg-transparent border border-surface-lighter" />
    </label>
  </div>

  <label class="block text-xs text-gray-400">
    <span class="flex justify-between">
      <span>{i18n.t('gradient.angle')}</span>
      <span>{editor.gradientAngle}°</span>
    </span>
    <input
      type="range"
      min="0"
      max="359"
      value={editor.gradientAngle}
      aria-valuetext={`${editor.gradientAngle}°`}
      oninput={(event) => editor.setGradientAngle(event.currentTarget.valueAsNumber)}
      class="w-full"
    />
  </label>

  <button
    type="button"
    onclick={() => editor.commitGradient()}
    disabled={!editor.activeLayer || editor.activeLayer.isAdjustment}
    class="w-full px-3 py-1.5 rounded bg-accent text-surface-dark text-sm font-medium disabled:opacity-30"
  >{i18n.t('gradient.apply')}</button>

  <p class="text-xs text-gray-400">{i18n.t('gradient.hint')}</p>
</div>
