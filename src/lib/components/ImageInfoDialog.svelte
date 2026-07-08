<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  let showInfo = $state(false);
</script>

{#if showInfo}
  <div class="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
    <div class="bg-surface-light rounded-lg p-6 max-w-sm w-full mx-4 border border-surface-lighter">
      <h2 class="text-lg font-semibold mb-4">Image Information</h2>
      <dl class="space-y-2 text-sm">
        <div class="flex justify-between">
          <dt class="text-gray-500">Dimensions</dt>
          <dd>{editor.width} × {editor.height}px</dd>
        </div>
        <div class="flex justify-between">
          <dt class="text-gray-500">Total pixels</dt>
          <dd>{(editor.width * editor.height).toLocaleString()}</dd>
        </div>
        <div class="flex justify-between">
          <dt class="text-gray-500">Color depth</dt>
          <dd>32-bit RGBA</dd>
        </div>
        <div class="flex justify-between">
          <dt class="text-gray-500">Layers</dt>
          <dd>{editor.layers.length}</dd>
        </div>
        <div class="flex justify-between">
          <dt class="text-gray-500">Visible layers</dt>
          <dd>{editor.layers.filter((l) => l.visible).length}</dd>
        </div>
        <div class="flex justify-between">
          <dt class="text-gray-500">Memory estimate</dt>
          <dd>{Math.round(editor.layers.reduce((sum, l) => sum + l.width * l.height * 4, 0) / 1024)} KB</dd>
        </div>
        <div class="flex justify-between">
          <dt class="text-gray-500">Zoom</dt>
          <dd>{Math.round(editor.zoom * 100)}%</dd>
        </div>
      </dl>
      <div class="flex justify-end mt-4">
        <button
          class="px-4 py-2 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover font-medium transition-colors"
          onclick={() => { showInfo = false; }}
        >Close</button>
      </div>
    </div>
  </div>
{/if}

<button
  class="hover:text-accent text-gray-500 text-xs"
  onclick={() => { showInfo = true; }}
  title="Image Information"
>Info</button>
