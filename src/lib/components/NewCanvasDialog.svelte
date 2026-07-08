<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { toast } from '../stores/toast.svelte';
  import { getErrorMessage, validateCanvasSize } from '../utils/limits';

  interface Props { onclose?: () => void; }
  let { onclose }: Props = $props();

  let width = $state(1920);
  let height = $state(1080);

  const presets = [
    { label: 'Full HD', w: 1920, h: 1080 },
    { label: 'HD', w: 1280, h: 720 },
    { label: 'Square', w: 1080, h: 1080 },
    { label: 'A4 300dpi', w: 2480, h: 3508 },
    { label: 'Instagram', w: 1080, h: 1080 },
    { label: 'Twitter', w: 1500, h: 500 },
  ];

  function apply() {
    try {
      validateCanvasSize(width, height, 'New canvas');
      editor.newCanvas(width, height);
      onclose?.();
    } catch (error) {
      toast.error(`Could not create canvas: ${getErrorMessage(error)}`);
    }
  }

  function applyPreset(w: number, h: number) {
    width = w;
    height = h;
  }
</script>

<div class="fixed inset-0 bg-black/50 flex items-center justify-center z-50" role="presentation" onclick={() => onclose?.()} onkeydown={(e) => e.key === 'Escape' && onclose?.()}>
  <div class="bg-surface-light rounded-lg p-6 w-80 shadow-2xl" role="dialog" aria-label="New Canvas" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <h2 class="text-lg font-semibold mb-4">New Canvas</h2>

    <div class="space-y-4">
      <div class="flex items-center gap-2">
        <div class="flex-1">
          <label class="text-xs text-gray-500 block mb-1">
            Width
            <input
              type="number"
              bind:value={width}
              class="w-full bg-surface-dark px-3 py-2 rounded text-sm outline-none border border-surface-lighter focus:border-accent mt-1"
            />
          </label>
        </div>
        <span class="mt-5 text-gray-500">x</span>
        <div class="flex-1">
          <label class="text-xs text-gray-500 block mb-1">
            Height
            <input
              type="number"
              bind:value={height}
              class="w-full bg-surface-dark px-3 py-2 rounded text-sm outline-none border border-surface-lighter focus:border-accent mt-1"
            />
          </label>
        </div>
      </div>

      <div>
        <span class="text-xs text-gray-500 block mb-2">Presets</span>
        <div class="grid grid-cols-3 gap-1.5">
          {#each presets as preset}
            <button
              class="px-2 py-1.5 rounded text-xs bg-surface-dark hover:bg-surface-lighter text-gray-400 transition-colors"
              onclick={() => applyPreset(preset.w, preset.h)}
            >
              {preset.label}
            </button>
          {/each}
        </div>
      </div>
    </div>

    <div class="flex gap-2 mt-6">
      <button class="flex-1 px-4 py-2 rounded bg-surface-dark hover:bg-surface-lighter text-gray-400 text-sm" onclick={() => onclose?.()}>
        Cancel
      </button>
      <button class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover font-medium text-sm" onclick={apply}>
        Create
      </button>
    </div>
  </div>
</div>
