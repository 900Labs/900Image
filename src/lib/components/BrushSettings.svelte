<script lang="ts">
  import { editor } from '../stores/editor.svelte';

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
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">Brush</span>
  </div>
  <div class="px-3 pb-3 space-y-3">
    <div>
      <label for="brush-color" class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>Color</span>
        <span class="font-mono">{editor.brushColor}</span>
      </label>
      <div class="flex items-center gap-2">
        <input
          id="brush-color"
          type="color"
          value={editor.brushColor}
          oninput={onColorInput}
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
      <label for="brush-size" class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>Size</span>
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
  </div>
</div>
