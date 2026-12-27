<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { createBatchArchive, nameBatchOutputs } from '../utils/batch-archive';
  import { DOWNLOAD_RETRY_MESSAGE, requestDownload } from '../utils/download';
  import { i18n } from '../utils/i18n.svelte';
  import { defaultBatchOptions, processImageFile, type BatchOptions, type BatchResult } from '../utils/batch';
  import { supportsCanvasWebP, WEBP_UNAVAILABLE_MESSAGE } from '../utils/canvas-encoder';
  import { localizeDiagnostic } from '../utils/diagnostics';
  import {
    LIMITS,
    formatBytes,
    SUPPORTED_IMAGE_EXTENSIONS,
    SUPPORTED_IMAGE_MIME_TYPES,
    isSupportedImageFile,
  } from '../utils/limits';
  import { toast } from '../stores/toast.svelte';

  let { onclose }: { onclose: () => void } = $props();

  let files = $state<File[]>([]);
  let fileInput: HTMLInputElement;
  let filePicker: HTMLButtonElement;
  let progressStatus = $state<HTMLDivElement>();
  let downloadButton = $state<HTMLButtonElement>();
  let options = $state<BatchOptions>({ ...defaultBatchOptions });
  let processing = $state(false);
  let results = $state<BatchResult[]>([]);
  let progress = $state(0);
  let archive = $state<Blob>();
  let downloading = $state(false);
  const lifetime = new AbortController();
  let resultList = $state<HTMLDivElement>();
  const outputs = $derived(results.filter(result => result.success));
  onDestroy(() => lifetime.abort());
  const fileAccept = [...SUPPORTED_IMAGE_MIME_TYPES, ...SUPPORTED_IMAGE_EXTENSIONS].join(',');
  const supportsWebP = supportsCanvasWebP();

  function handleFileSelect(e: Event) {
    const input = e.target as HTMLInputElement;
    if (input.files) {
      setFiles([...Array.from(input.files)]);
    }
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    if (e.dataTransfer?.files) {
      setFiles([...files, ...Array.from(e.dataTransfer.files)]);
    }
  }

  async function processAll(trigger: HTMLButtonElement) {
    if (files.length === 0 || processing || downloading) return;
    const batchFiles = [...files];
    const batchOptions = { ...options };
    const focusProgress = document.activeElement === trigger;
    processing = true;
    results = [];
    archive = undefined;
    progress = 0;
    if (focusProgress) {
      await tick();
      if (document.activeElement === trigger || document.activeElement === document.body) {
        progressStatus?.focus();
      }
    }

    let retainedOutputBytes = 0;
    for (let i = 0; i < batchFiles.length; i++) {
      if (lifetime.signal.aborted) return;
      let result = await processImageFile(batchFiles[i], batchOptions);
      if (lifetime.signal.aborted) return;
      if (result.success && retainedOutputBytes + result.blob.size > LIMITS.maxBatchOutputBytes) {
        result = {
          filename: result.filename,
          blob: new Blob([]),
          success: false,
          error: i18n.t('batch.memoryLimit'),
        };
        results = [...results, result];
        toast.error(i18n.t('batch.stoppedAtLimit', { limit: formatBytes(LIMITS.maxBatchOutputBytes) }));
        break;
      }
      if (result.success) retainedOutputBytes += result.blob.size;
      results = [...results, result];
      progress = Math.round(((i + 1) / batchFiles.length) * 100);
    }
    // Finish the archive before the click so the browser receives one
    // ordinary user-initiated download, even for the full batch.
    if (outputs.length > 1) {
      try {
        results = nameBatchOutputs(results);
        archive = await createBatchArchive(outputs, lifetime.signal);
      } catch {
        // Keep individual downloads available when the archive cannot be built.
      }
      if (lifetime.signal.aborted) return;
    }
    const focusResult = document.activeElement === progressStatus;
    processing = false;
    const failed = results.filter((result) => !result.success).length;
    if (failed > 0) {
      toast.error(i18n.t('batch.failed', { count: failed }));
    } else if (outputs.length === 1 || archive) {
      toast.success(i18n.t('batch.complete'));
    }
    if (focusResult) {
      await tick();
      if (!trigger.isConnected || document.activeElement !== document.body) return;
      const outputAction = downloadButton?.disabled === false
        ? downloadButton : resultList?.querySelector('button');
      const next = outputAction ?? (trigger.disabled ? filePicker : trigger);
      next.focus();
    }
  }

  async function download(result?: BatchResult) {
    if (processing || downloading) return;
    const output = result ?? (archive ? { blob: archive, filename: '900Image.zip' } : outputs[0]);
    if (!output) return;
    downloading = true;
    try {
      await requestDownload(output.blob, output.filename, lifetime.signal);
    } catch {
      if (!lifetime.signal.aborted) toast.error(localizeDiagnostic(DOWNLOAD_RETRY_MESSAGE, i18n.locale));
    } finally {
      downloading = false;
    }
  }

  function removeFile(index: number, trigger: HTMLButtonElement) {
    if (processing || downloading) return;
    archive = undefined;
    results = [];
    if (document.activeElement === trigger && index === files.length - 1) filePicker.focus();
    files = files.filter((_, i) => i !== index);
  }

  function setFiles(nextFiles: File[]) {
    if (processing || downloading) return;
    archive = undefined;
    results = [];
    const supportedFiles = nextFiles.filter(isSupportedImageFile);
    const skippedUnsupported = nextFiles.length - supportedFiles.length;
    if (skippedUnsupported > 0) {
      toast.error(i18n.t('toast.skippedUnsupported', { count: skippedUnsupported }));
    }
    if (supportedFiles.length > LIMITS.maxBatchFiles) {
      files = supportedFiles.slice(0, LIMITS.maxBatchFiles);
      toast.error(i18n.t('batch.fileLimit', { count: LIMITS.maxBatchFiles }));
      return;
    }
    files = supportedFiles;
  }
</script>

<div
  class="fixed inset-0 bg-black/60 flex items-center justify-center z-50"
  role="presentation"
  onclick={onclose}
  onkeydown={(e) => e.key === 'Escape' && onclose()}
>
  <div
    class="bg-surface-light rounded-lg shadow-xl w-full max-w-2xl max-h-[85vh] overflow-y-auto p-5"
    role="dialog"
    aria-modal="true"
    aria-label={i18n.t('batch.title')}
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => e.stopPropagation()}
  >
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-semibold">{i18n.t('batch.title')}</h2>
      <button class="text-gray-400 hover:text-gray-200 text-xl" onclick={onclose} aria-label={i18n.t('dialog.close')}>✕</button>
    </div>

    <div class="space-y-4">
      <div>
        <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-2">{i18n.t('batch.files', { count: files.length })}</span>
        <input bind:this={fileInput} id="batch-file-input" type="file" disabled={processing || downloading} accept={fileAccept} multiple class="hidden" onchange={handleFileSelect} />
        <button
          bind:this={filePicker}
          type="button"
          disabled={processing || downloading}
          data-dialog-focus
          class="w-full border-2 border-dashed border-surface-lighter rounded-lg p-4 text-center text-sm text-gray-500 hover:text-gray-300"
          onclick={() => fileInput.click()}
          ondrop={handleDrop}
          ondragover={(e) => e.preventDefault()}
        >
          {i18n.t('batch.chooseFiles')}
        </button>
        {#if files.length > 0}
          <div class="mt-2 space-y-1 max-h-32 overflow-y-auto">
            {#each files as file, i}
              <div class="flex items-center justify-between text-xs text-gray-400 px-2 py-1 rounded hover:bg-surface-lighter">
                <span class="truncate"><bdi>{file.name}</bdi></span>
                <button class="text-gray-500 hover:text-red-400 ml-2" disabled={processing || downloading} onclick={(event) => removeFile(i, event.currentTarget)} aria-label={i18n.t('batch.removeFile', { name: file.name })}>✕</button>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <div class="border-t border-surface-lighter pt-4">
        <label class="flex items-center gap-2 text-sm mb-2">
          <input type="checkbox" bind:checked={options.resizeEnabled} class="accent-accent" />
          <span>{i18n.t('export.resize')}</span>
        </label>
        {#if options.resizeEnabled}
          <div class="grid grid-cols-2 gap-3 mb-2">
            <div>
              <label class="text-xs text-gray-500">
                {i18n.t('dialog.width')}
                <input type="number" bind:value={options.resizeWidth} class="w-full bg-surface-dark text-sm px-2 py-1 rounded mt-1" />
              </label>
            </div>
            <div>
              <label class="text-xs text-gray-500">
                {i18n.t('dialog.height')}
                <input type="number" bind:value={options.resizeHeight} class="w-full bg-surface-dark text-sm px-2 py-1 rounded mt-1" />
              </label>
            </div>
          </div>
          <label class="flex items-center gap-2 text-xs text-gray-500">
            <input type="checkbox" bind:checked={options.maintainAspect} class="accent-accent" />
            <span>{i18n.t('dialog.lockAspect')}</span>
          </label>
        {/if}
      </div>

      <div class="border-t border-surface-lighter pt-4">
        <label class="flex items-center gap-2 text-sm mb-2">
          <input type="checkbox" bind:checked={options.adjustmentsEnabled} class="accent-accent" />
          <span>{i18n.t('adjustments.title')}</span>
        </label>
        {#if options.adjustmentsEnabled}
          <div class="space-y-2">
            <div>
              <label class="text-xs text-gray-500 flex justify-between"><span>{i18n.t('adjustments.brightness')}</span><span aria-hidden="true">{options.brightness}</span>
                <input type="range" min="-100" max="100" bind:value={options.brightness} class="w-full" />
              </label>
            </div>
            <div>
              <label class="text-xs text-gray-500 flex justify-between"><span>{i18n.t('adjustments.contrast')}</span><span aria-hidden="true">{options.contrast}</span>
                <input type="range" min="-100" max="100" bind:value={options.contrast} class="w-full" />
              </label>
            </div>
            <div>
              <label class="text-xs text-gray-500 flex justify-between"><span>{i18n.t('adjustments.saturation')}</span><span aria-hidden="true">{options.saturation}</span>
                <input type="range" min="-100" max="100" bind:value={options.saturation} class="w-full" />
              </label>
            </div>
          </div>
        {/if}
      </div>

      <div class="border-t border-surface-lighter pt-4">
        <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-2">{i18n.t('batch.output')}</span>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-gray-500">
              {i18n.t('export.format')}
              <select
                bind:value={options.format}
                class="w-full bg-surface-dark text-sm px-2 py-1 rounded mt-1"
                aria-describedby={supportsWebP ? undefined : 'batch-webp-note'}
              >
                <option value="jpeg">JPEG</option>
                <option value="png">PNG</option>
                <option value="webp" disabled={!supportsWebP}>WebP</option>
              </select>
            </label>
          </div>
          <div>
            <label class="text-xs text-gray-500">
              {i18n.t('export.qualityValue', { value: options.quality })}
              <input type="range" min="10" max="100" bind:value={options.quality} aria-label={i18n.t('export.quality')} class="w-full mt-1" />
            </label>
          </div>
        </div>
        {#if !supportsWebP}
          <p id="batch-webp-note" class="mt-2 text-xs text-gray-400">{localizeDiagnostic(WEBP_UNAVAILABLE_MESSAGE, i18n.locale)}</p>
        {/if}
      </div>

      {#if processing}
        <div bind:this={progressStatus} role="group" aria-label={i18n.t('batch.processing')} tabindex="-1">
          <div class="w-full bg-surface-dark rounded-full h-2 overflow-hidden"
            role="progressbar" aria-label={i18n.t('batch.processing')} aria-valuenow={progress}>
            <div class="bg-accent h-full transition-all" style="width: {progress}%"></div>
          </div>
          <p class="text-xs text-gray-500 text-center mt-1" aria-hidden="true">{progress}%</p>
        </div>
      {/if}

      {#if results.length > 0}
        <div class="border-t border-surface-lighter pt-4">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('batch.results', { success: outputs.length, total: results.length })}</span>
            <button
              bind:this={downloadButton}
              class="px-3 py-1 rounded text-xs bg-accent text-surface-dark hover:bg-accent-hover"
              onclick={() => download()}
              disabled={processing || (!archive && outputs.length !== 1)}
              aria-disabled={downloading}
            >{i18n.t('batch.downloadAll')}{outputs.length > 1 ? ' (ZIP)' : ''}</button>
          </div>
          {#if !processing && outputs.length > 1 && !archive}
            <p role="alert" class="mb-2 text-sm text-red-400">{i18n.t('batch.archiveFailed')}</p>
          {/if}
          <div bind:this={resultList} class="space-y-1 max-h-32 overflow-y-auto">
            {#each results as result}
              <div class="flex items-center justify-between text-xs px-2 py-1 rounded {result.success ? 'text-gray-400' : 'text-red-400'}">
                <div class="min-w-0">
                  <p class="truncate"><bdi>{result.filename}</bdi></p>
                  {#if result.error}
                    <p class="break-words">{result.error}</p>
                  {/if}
                </div>
                {#if result.success && !processing && outputs.length > 1}
                  <button
                    class="ms-2 shrink-0 rounded px-2 py-1 text-accent hover:bg-surface-lighter"
                    aria-label={i18n.t('export.download') + ' ' + result.filename}
                    aria-disabled={downloading}
                    onclick={() => download(result)}
                  >{i18n.t('export.download')}</button>
                {:else}
                  <span aria-hidden="true">{result.success ? '✓' : '✕'}</span>
                {/if}
                <span class="sr-only">{i18n.t(result.success ? 'batch.succeeded' : 'batch.fileFailed')}</span>
              </div>
            {/each}
          </div>
        </div>
      {/if}

      <div class="flex gap-2 pt-2">
        <button
          class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover disabled:opacity-30 text-sm font-medium"
          onclick={(event) => processAll(event.currentTarget)}
          disabled={files.length === 0 || processing || downloading}
        >
          {i18n.t(processing ? 'batch.processing' : 'batch.process')}
        </button>
        <button
          class="px-4 py-2 rounded hover:bg-surface-lighter text-gray-400 text-sm"
          onclick={onclose}
        >{i18n.t('dialog.close')}</button>
      </div>
    </div>
  </div>
</div>
