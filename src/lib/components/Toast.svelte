<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { toast } from '../stores/toast.svelte';
  import { fade, fly } from 'svelte/transition';
</script>

<div class="fixed bottom-12 right-4 z-[100] flex flex-col gap-2 pointer-events-none">
  {#each toast.toasts as t (t.id)}
    <div
      in:fly={{ y: 20, duration: 200 }}
      out:fade={{ duration: 150 }}
      class="px-4 py-2.5 rounded-lg shadow-lg text-sm pointer-events-auto max-w-xs {t.type === 'error' ? 'bg-red-600 text-white' : t.type === 'success' ? 'bg-green-600 text-white' : 'bg-surface-light text-gray-200 border border-surface-lighter'}"
      role="alert"
    >
      {t.message}
      <button
        class="ml-2 opacity-60 hover:opacity-100"
        onclick={() => toast.dismiss(t.id)}
        aria-label={i18n.t('toast.dismiss')}
      >×</button>
    </div>
  {/each}
</div>
