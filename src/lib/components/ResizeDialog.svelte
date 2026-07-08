<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { toast } from '../stores/toast.svelte';
  import { getErrorMessage, validateCanvasSize } from '../utils/limits';

  interface Props { onclose?: () => void; }
  let { onclose }: Props = $props();

  let width = $state(0);
  let height = $state(0);
  let aspectLock = $state(true);
  let originalRatio = 0;

  $effect(() => {
    if (editor.width > 0) {
      originalRatio = editor.width / editor.height;
      width = editor.width;
      height = editor.height;
    }
  });

  function onWidthChange() {
    if (aspectLock && originalRatio > 0) {
      height = Math.round(width / originalRatio);
    }
  }

  function onHeightChange() {
    if (aspectLock && originalRatio > 0) {
      width = Math.round(height * originalRatio);
    }
  }

  function apply() {
    try {
      validateCanvasSize(width, height, 'Resize');
      editor.resizeCanvas(width, height);
      onclose?.();
    } catch (error) {
      toast.error(`Resize failed: ${getErrorMessage(error)}`);
    }
  }
</script>

<div class="fixed inset-0 bg-black/50 flex items-center justify-center z-50" role="presentation" onclick={() => onclose?.()} onkeydown={(e) => e.key === 'Escape' && onclose?.()}>
  <div class="bg-surface-light rounded-lg p-6 w-80 shadow-2xl" role="dialog" aria-label="Resize Canvas" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <h2 class="text-lg font-semibold mb-4">Resize Canvas</h2>

    <div class="space-y-4">
      <div class="flex items-center gap-2">
        <div class="flex-1">
          <label class="text-xs text-gray-500 block mb-1">
            Width
            <input
              type="number"
              bind:value={width}
              oninput={onWidthChange}
              class="w-full bg-surface-dark px-3 py-2 rounded text-sm outline-none border border-surface-lighter focus:border-accent mt-1"
            />
          </label>
        </div>
        <button
          class="mt-5 px-2 py-2 text-sm rounded hover:bg-surface-lighter {aspectLock ? 'text-accent' : 'text-gray-500'}"
          onclick={() => aspectLock = !aspectLock}
          title="Lock aspect ratio"
        >
          {aspectLock ? 'Lock' : 'Free'}
        </button>
        <div class="flex-1">
          <label class="text-xs text-gray-500 block mb-1">
            Height
            <input
              type="number"
              bind:value={height}
              oninput={onHeightChange}
              class="w-full bg-surface-dark px-3 py-2 rounded text-sm outline-none border border-surface-lighter focus:border-accent mt-1"
            />
          </label>
        </div>
      </div>
      <p class="text-xs text-gray-600">Current: {editor.width} x {editor.height}px</p>
    </div>

    <div class="flex gap-2 mt-6">
      <button class="flex-1 px-4 py-2 rounded bg-surface-dark hover:bg-surface-lighter text-gray-400 text-sm" onclick={() => onclose?.()}>
        Cancel
      </button>
      <button class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover font-medium text-sm" onclick={apply}>
        Apply
      </button>
    </div>
  </div>
</div>
