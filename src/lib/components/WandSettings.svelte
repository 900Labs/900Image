<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { editor } from '../stores/editor.svelte';

  function onToleranceInput(e: Event) {
    editor.wandTolerance = parseFloat((e.target as HTMLInputElement).value);
  }
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('tool.wand')}</span>
  </div>
  <div class="px-3 pb-3 space-y-3">
    <div>
      <label class="text-xs text-gray-500 flex items-center justify-between mb-1">
        <span>{i18n.t('tool.tolerance')}</span>
        <span>{editor.wandTolerance}</span>
        <input
          type="range"
          min="0"
          max="100"
          value={editor.wandTolerance}
          oninput={onToleranceInput}
          class="w-full"
        />
      </label>
    </div>

    <p class="text-xs text-gray-600">{i18n.t('wand.hint')}</p>
  </div>
</div>
