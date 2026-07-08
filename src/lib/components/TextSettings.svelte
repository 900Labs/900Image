<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  const fonts = [
    'Arial',
    'Helvetica',
    'Times New Roman',
    'Courier New',
    'Georgia',
    'Palatino',
    'Garamond',
    'Comic Sans MS',
    'Trebuchet MS',
    'Verdana',
    'Impact',
    'sans-serif',
    'serif',
    'monospace',
  ];

  function onColorInput(e: Event) {
    editor.setTextColor((e.target as HTMLInputElement).value);
  }

  function onFontChange(e: Event) {
    editor.setTextFont((e.target as HTMLSelectElement).value);
  }

  function onSizeInput(e: Event) {
    editor.setTextSize(parseFloat((e.target as HTMLInputElement).value));
  }
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">Text</span>
  </div>
  <div class="px-3 pb-3 space-y-3">
    <div>
      <label class="text-xs text-gray-500 block mb-1">
        Font
        <select
          class="w-full bg-surface-dark text-sm px-2 py-1.5 rounded outline-none border border-surface-lighter focus:border-accent mt-1"
          value={editor.textFont}
          onchange={onFontChange}
        >
          {#each fonts as font}
            <option value={font}>{font}</option>
          {/each}
        </select>
      </label>
    </div>

    <div>
      <label class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>Size</span>
        <span>{editor.textSize}px</span>
        <input
          type="range"
          min="8"
          max="200"
          value={editor.textSize}
          oninput={onSizeInput}
          class="w-full"
        />
      </label>
    </div>

    <div>
      <label class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>Color</span>
        <span class="font-mono">{editor.textColor}</span>
        <input
          type="color"
          value={editor.textColor}
          oninput={onColorInput}
          class="w-full h-8 rounded cursor-pointer bg-transparent border border-surface-lighter"
        />
      </label>
    </div>

    <div class="flex gap-2">
      <button
        class="flex-1 px-3 py-1.5 rounded text-sm transition-colors {editor.textBold ? 'bg-accent text-surface-dark font-bold' : 'bg-surface-dark hover:bg-surface-lighter text-gray-400'}"
        onclick={() => editor.setTextBold(!editor.textBold)}
      >
        Bold
      </button>
      <button
        class="flex-1 px-3 py-1.5 rounded text-sm transition-colors {editor.textItalic ? 'bg-accent text-surface-dark italic' : 'bg-surface-dark hover:bg-surface-lighter text-gray-400'}"
        onclick={() => editor.setTextItalic(!editor.textItalic)}
      >
        Italic
      </button>
    </div>

    <p class="text-xs text-gray-600">Click on the canvas to place text, then type and press Enter.</p>
  </div>
</div>
