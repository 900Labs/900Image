<script lang="ts">
  import type { ProjectFile } from '../utils/project';

  interface Props {
    project: ProjectFile;
    onrestore: () => void;
    ondiscard: () => void;
  }

  let { project, onrestore, ondiscard }: Props = $props();

  let dateStr = $derived(new Date(project.savedAt).toLocaleString());
</script>

<div class="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
  <div class="bg-surface-light rounded-lg p-6 max-w-md w-full mx-4 border border-surface-lighter">
    <h2 class="text-lg font-semibold mb-2">Recover Previous Session?</h2>
    <p class="text-sm text-gray-400 mb-4">
      An autosaved project from <span class="text-gray-200">{dateStr}</span> was found with
      <span class="text-gray-200">{project.layers.length}</span> layer(s) and dimensions
      <span class="text-gray-200">{project.canvasWidth} × {project.canvasHeight}px</span>.
    </p>
    <div class="flex gap-2 justify-end">
      <button
        class="px-4 py-2 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors"
        onclick={ondiscard}
      >Discard</button>
      <button
        class="px-4 py-2 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover font-medium transition-colors"
        onclick={onrestore}
      >Restore</button>
    </div>
  </div>
</div>
