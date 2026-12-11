<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { i18n } from '../utils/i18n.svelte';

  const swatches = [
    '#ffffff', '#000000', '#ff0000', '#00ff00',
    '#0000ff', '#ffff00', '#00ffff', '#ff00ff',
    '#ff8800', '#888888', '#444444', '#89b4fa',
  ];

  function onColorInput(e: Event) {
    editor.setBrushColor((e.target as HTMLInputElement).value);
  }

  function onSizeInput(e: Event) {
    editor.setBrushSize(parseFloat((e.target as HTMLInputElement).value));
  }

  function pickSwatch(color: string) {
    editor.setBrushColor(color);
  }
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">
      {editor.isPaintingMask ? i18n.t('layer.maskEditing') : i18n.t(`tool.${editor.tool}`)}
    </span>
  </div>
  <div class="px-3 pb-3 space-y-3">
    {#if editor.tool === 'brush' && !editor.isPaintingMask}
      <div>
        <label for="brush-color" class="text-xs text-gray-500 flex items-center justify-between mb-1">
          <span>{i18n.t('brush.color')}</span>
          <span class="font-mono">{editor.brushColor}</span>
        </label>
        <div class="flex items-start gap-2">
          <input
            id="brush-color"
            type="color"
            value={editor.brushColor}
            oninput={onColorInput}
            class="color-picker rounded cursor-pointer bg-transparent border border-surface-lighter"
          />
          <div class="swatches grid gap-1 flex-1 min-w-0">
            {#each swatches as color}
              <button
                class="rounded border border-surface-lighter hover:scale-110 transition-transform {editor.brushColor === color ? 'ring-2 ring-accent' : ''}"
                style="background: {color}"
                onclick={() => pickSwatch(color)}
                title={color}
                aria-label={color}
                aria-pressed={editor.brushColor === color}
              ></button>
            {/each}
          </div>
        </div>
      </div>
    {/if}

    <div>
      <label for="brush-size" class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>{i18n.t('brush.size')}</span>
        <span>{editor.brushSize}px</span>
      </label>
      <input
        id="brush-size"
        type="range"
        min="1"
        max="100"
        value={editor.brushSize}
        oninput={onSizeInput}
        class="w-full"
      />
    </div>

    {#if editor.tool === 'brush' || editor.tool === 'eraser'}
      <div>
        <label for="brush-hardness" class="text-xs text-gray-500 flex items-center justify-between mb-1">
          <span>{i18n.t('brush.hardness')}</span>
          <span>{Math.round(editor.brushHardness * 100)}%</span>
        </label>
        <input
          id="brush-hardness"
          type="range"
          min="0"
          max="100"
          value={editor.brushHardness * 100}
          oninput={(e) => editor.setBrushHardness(e.currentTarget.valueAsNumber / 100)}
          class="w-full"
        />
      </div>
      <div>
        <label for="brush-opacity" class="text-xs text-gray-500 flex items-center justify-between mb-1">
          <span>{i18n.t('brush.opacity')}</span>
          <span>{Math.round(editor.brushOpacity * 100)}%</span>
        </label>
        <input
          id="brush-opacity"
          type="range"
          min="0"
          max="100"
          value={editor.brushOpacity * 100}
          oninput={(e) => editor.setBrushOpacity(e.currentTarget.valueAsNumber / 100)}
          class="w-full"
        />
      </div>
      <label class="pen-pressure flex items-center gap-2 text-xs text-gray-400">
        <input type="checkbox" bind:checked={editor.usePenPressure} />
        {i18n.t('brush.penPressure')}
      </label>
    {/if}
  </div>
</div>

<style>
  .color-picker {
    inline-size: 2.5rem;
    block-size: 2rem;
    flex-shrink: 0;
  }

  .swatches {
    --swatch-size: 1.5rem;
    grid-template-columns: repeat(auto-fit, minmax(var(--swatch-size), 1fr));
  }

  .swatches button {
    block-size: var(--swatch-size);
  }

  @media (pointer: coarse), (max-width: 767px) {
    .swatches { --swatch-size: 44px; }
    .color-picker { inline-size: 44px; }
    .color-picker, .pen-pressure { min-block-size: 44px; }
  }
</style>
