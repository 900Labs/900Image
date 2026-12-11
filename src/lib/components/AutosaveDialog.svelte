<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import type { ProjectFile } from '../utils/project';

  interface Props {
    project: ProjectFile;
    onrestore: () => void;
    ondiscard: () => void;
  }

  let { project, onrestore, ondiscard }: Props = $props();

  let dateStr = $derived(new Date(project.savedAt).toLocaleString(i18n.locale));
</script>

<div class="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
  <div role="dialog" aria-modal="true" aria-labelledby="autosave-title" aria-describedby="autosave-details" tabindex="-1"
    class="bg-surface-light rounded-lg p-6 max-w-md w-full mx-4 border border-surface-lighter">
    <h2 id="autosave-title" class="text-lg font-semibold mb-2">{i18n.t('autosave.title')}</h2>
    <p id="autosave-details" class="text-sm text-gray-400 mb-4">
      {i18n.t('autosave.details', {
        date: dateStr,
        count: project.layers.length,
        width: project.canvasWidth,
        height: project.canvasHeight,
      })}
    </p>
    <div class="flex gap-2 justify-end">
      <button
        class="px-4 py-2 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors"
        onclick={ondiscard}
      >{i18n.t('autosave.discard')}</button>
      <button
        data-dialog-focus
        class="px-4 py-2 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover font-medium transition-colors"
        onclick={onrestore}
      >{i18n.t('autosave.restore')}</button>
    </div>
  </div>
</div>
