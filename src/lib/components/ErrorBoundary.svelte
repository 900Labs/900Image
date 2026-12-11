<script lang="ts">
  import { i18n } from '../utils/i18n.svelte';
  import { onMount } from 'svelte';
  import type { Snippet } from 'svelte';
  import { getErrorMessage } from '../utils/limits';

  let { children }: { children?: Snippet } = $props();
  let message = $state<string | null>(null);

  onMount(() => {
    const onError = (event: ErrorEvent) => {
      message = getErrorMessage(event.error || event.message);
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      message = getErrorMessage(event.reason);
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);

    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  });
</script>

{#if message}
  <div class="h-screen w-screen bg-surface text-gray-200 flex items-center justify-center p-6">
    <div class="max-w-md bg-surface-light border border-red-500/40 rounded-lg p-5 shadow-xl">
      <h1 class="text-lg font-semibold text-red-300 mb-2">{i18n.t('error.unexpected')}</h1>
      <p class="text-sm text-gray-400 mb-4">{message}</p>
      <button
        class="px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover text-sm font-medium"
        onclick={() => location.reload()}
      >
        {i18n.t('error.reload')}
      </button>
    </div>
  </div>
{:else}
  {@render children?.()}
{/if}
