<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';

  const swatches = [
    '#ffffff', '#000000', '#ff0000', '#00ff00',
    '#0000ff', '#ffff00', '#00ffff', '#ff00ff',
    '#ff8800', '#888888', '#444444', '#89b4fa',
  ];

  function onColorInput(e: Event) {
    editor.setBrushColor((e.target as HTMLInputElement).value);
  }

  function onToleranceInput(e: Event) {
    editor.setFillTolerance(parseFloat((e.target as HTMLInputElement).value));
  }

  function pickSwatch(color: string) {
    editor.setBrushColor(color);
  }
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('tool.fill')}</span>
  </div>
  <div class="px-3 pb-3 space-y-3">
    <div>
      <span class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>{i18n.t('brush.color')}</span>
        <span class="font-mono">{editor.brushColor}</span>
      </span>
      <div class="flex items-center gap-2 mt-1">
        <input
          type="color"
          value={editor.brushColor}
          oninput={onColorInput}
          aria-label={i18n.t('fill.color')}
          class="w-10 h-8 rounded cursor-pointer bg-transparent border border-surface-lighter"
        />
        <div class="grid grid-cols-6 gap-1 flex-1">
          {#each swatches as color}
            <button
              class="w-6 h-6 rounded border border-surface-lighter hover:scale-110 transition-transform {editor.brushColor === color ? 'ring-2 ring-accent' : ''}"
              style="background: {color}"
              onclick={() => pickSwatch(color)}
              title={color}
            ></button>
          {/each}
        </div>
      </div>
    </div>

    <div>
      <label class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>{i18n.t('tool.tolerance')}</span>
        <span>{editor.fillTolerance}</span>
        <input
          type="range"
          min="0"
          max="100"
          value={editor.fillTolerance}
          oninput={onToleranceInput}
          class="w-full"
        />
      </label>
    </div>

    <p class="text-xs text-gray-600">{i18n.t('fill.hint')}</p>
  </div>
</div>
