<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import type { AutosaveEntry } from '../utils/storage';

  interface Props {
    entries: AutosaveEntry[];
    busy: boolean;
    returning?: boolean;
    onrestore: (entry: AutosaveEntry) => void;
    ondiscard: (entry: AutosaveEntry) => void;
    onskip: () => void;
  }

  let { entries, busy, returning = false, onrestore, ondiscard, onskip }: Props = $props();

  let selectedKey = $state('');
  const selected = $derived(entries.find((entry) => entry.key === selectedKey) ?? entries[0]);

  function details(entry: AutosaveEntry) {
    return {
      date: new Date(entry.savedAt).toLocaleString(i18n.locale),
      count: entry.layerCount,
      width: entry.canvasWidth,
      height: entry.canvasHeight,
    };
  }
</script>

<div class="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
  <div role="dialog" aria-modal="true" aria-busy={busy} aria-labelledby="autosave-title" aria-describedby="autosave-details" tabindex="-1"
    class="bg-surface-light rounded-lg p-4 sm:p-6 max-w-md w-full max-h-full overflow-y-auto border border-surface-lighter">
    <h2 id="autosave-title" class="text-lg font-semibold mb-2">{i18n.t('autosave.title')}</h2>
    {#if entries.length > 1}
      <label for="autosave-entry" class="text-sm text-gray-300 block mb-1">{i18n.t('autosave.choose')}</label>
      <select
        id="autosave-entry"
        value={selected?.key}
        onchange={(event) => { selectedKey = event.currentTarget.value; }}
        disabled={busy}
        class="bg-surface-dark border border-surface-lighter rounded mb-3 px-2 py-2 text-sm text-gray-200 w-full min-w-0"
      >
        {#each entries as entry, index (entry.key)}
          <option value={entry.key}>
            {i18n.t('autosave.option', { number: (index + 1).toLocaleString(i18n.locale), ...details(entry) })}
          </option>
        {/each}
      </select>
    {/if}
    <p id="autosave-details" class="text-sm text-gray-400 mb-4">
      {selected ? i18n.t('autosave.details', details(selected)) : i18n.t('autosave.empty')}
    </p>
    <div class="flex flex-wrap gap-2 justify-end">
      <button
        data-dialog-focus={!busy && !selected ? '' : undefined}
        class="px-4 py-2 rounded text-sm hover:bg-surface-lighter text-gray-300 transition-colors disabled:opacity-50"
        onclick={onskip}
        disabled={busy}
        aria-describedby={!returning && entries.length ? 'autosave-skip-description' : undefined}
      >{i18n.t(returning ? 'dialog.cancel' : 'autosave.skip')}</button>
      <button
        class="px-4 py-2 rounded text-sm hover:bg-surface-lighter text-gray-300 transition-colors disabled:opacity-50"
        onclick={() => selected && ondiscard(selected)}
        disabled={busy || !selected}
      >{i18n.t('autosave.discard')}</button>
      <button
        data-dialog-focus={!busy && selected ? '' : undefined}
        class="px-4 py-2 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover font-medium transition-colors disabled:opacity-50"
        onclick={() => selected && onrestore(selected)}
        disabled={busy || !selected}
      >{i18n.t('autosave.restore')}</button>
    </div>
    {#if !returning && entries.length}
      <p id="autosave-skip-description" class="text-xs text-gray-400 mt-3">{i18n.t('autosave.skipHint')}</p>
    {/if}
  </div>
</div>
