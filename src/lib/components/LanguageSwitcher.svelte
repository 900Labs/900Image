<script lang="ts">
  import { i18n, LOCALES, type LocaleCode } from '../utils/i18n.svelte';
</script>

<div class="relative flex items-center gap-1">
  <label for="lang-select" class="text-xs text-gray-500 sr-only">{i18n.t('language.label')}</label>
  <select
    id="lang-select"
    class="bg-surface-dark text-xs text-gray-400 rounded px-1.5 py-1 border border-surface-lighter focus:outline-none focus:border-blue-500"
    value={i18n.locale}
    onchange={(e) => i18n.setLocale((e.target as HTMLSelectElement).value as LocaleCode)}
    aria-label={i18n.t('language.label')}
  >
    {#each LOCALES as loc}
      <option value={loc.code} lang={loc.code} dir={loc.rtl ? 'rtl' : 'ltr'}>{loc.name}</option>
    {/each}
  </select>
</div>
