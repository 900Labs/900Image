<script lang="ts">
  import { defaultBatchOptions, processImageFile, type BatchOptions, type BatchResult } from '../utils/batch';
  import {
    LIMITS,
    SUPPORTED_IMAGE_EXTENSIONS,
    SUPPORTED_IMAGE_MIME_TYPES,
    isSupportedImageFile,
  } from '../utils/limits';
  import { toast } from '../stores/toast.svelte';

  let { onclose }: { onclose: () => void } = $props();

  let files = $state<File[]>([]);
  let options = $state<BatchOptions>({ ...defaultBatchOptions });
  let processing = $state(false);
  let results = $state<BatchResult[]>([]);
  let progress = $state(0);
  const fileAccept = [...SUPPORTED_IMAGE_MIME_TYPES, ...SUPPORTED_IMAGE_EXTENSIONS].join(',');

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

  async function processAll() {
    processing = true;
    results = [];
    progress = 0;
    let retainedOutputBytes = 0;
    for (let i = 0; i < files.length; i++) {
      let result = await processImageFile(files[i], options);
      if (result.success && retainedOutputBytes + result.blob.size > LIMITS.maxBatchOutputBytes) {
        result = {
          filename: result.filename,
          blob: new Blob([]),
          success: false,
          error: 'Batch output memory limit reached.',
        };
        results = [...results, result];
        toast.error('Batch stopped after reaching the 256 MB output memory limit. Download the current results before processing more files.');
        break;
      }
      if (result.success) retainedOutputBytes += result.blob.size;
      results = [...results, result];
      progress = Math.round(((i + 1) / files.length) * 100);
    }
    processing = false;
    const failed = results.filter((result) => !result.success).length;
    if (failed > 0) {
      toast.error(`${failed} file${failed === 1 ? '' : 's'} failed during batch processing.`);
    } else {
      toast.success('Batch processing complete');
    }
  }

  function downloadAll() {
    for (const result of results) {
      if (!result.success) continue;
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename;
      a.click();
      URL.revokeObjectURL(url);
    }
  }

  function removeFile(index: number) {
    files = files.filter((_, i) => i !== index);
  }

  function setFiles(nextFiles: File[]) {
    const supportedFiles = nextFiles.filter(isSupportedImageFile);
    const skippedUnsupported = nextFiles.length - supportedFiles.length;
    if (skippedUnsupported > 0) {
      toast.error(`${skippedUnsupported} unsupported file${skippedUnsupported === 1 ? '' : 's'} skipped.`);
    }
    if (supportedFiles.length > LIMITS.maxBatchFiles) {
      files = supportedFiles.slice(0, LIMITS.maxBatchFiles);
      toast.error(`Batch limit is ${LIMITS.maxBatchFiles} files. Extra files were skipped.`);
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
    aria-label="Batch Processing"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => e.stopPropagation()}
  >
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-semibold">Batch Processing</h2>
      <button class="text-gray-400 hover:text-gray-200 text-xl" onclick={onclose}>✕</button>
    </div>

    <div class="space-y-4">
      <div>
        <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-2">Files ({files.length})</span>
        <div
          class="border-2 border-dashed border-surface-lighter rounded-lg p-4 text-center text-sm text-gray-500"
          role="button"
          tabindex="0"
          ondrop={handleDrop}
          ondragover={(e) => e.preventDefault()}
        >
          <input type="file" accept={fileAccept} multiple class="hidden" onchange={handleFileSelect} id="batch-file-input" />
          <label for="batch-file-input" class="cursor-pointer hover:text-gray-300">
            Click to select files or drag & drop here
          </label>
        </div>
        {#if files.length > 0}
          <div class="mt-2 space-y-1 max-h-32 overflow-y-auto">
            {#each files as file, i}
              <div class="flex items-center justify-between text-xs text-gray-400 px-2 py-1 rounded hover:bg-surface-lighter">
                <span class="truncate">{file.name}</span>
                <button class="text-gray-500 hover:text-red-400 ml-2" onclick={() => removeFile(i)}>✕</button>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <div class="border-t border-surface-lighter pt-4">
        <label class="flex items-center gap-2 text-sm mb-2">
          <input type="checkbox" bind:checked={options.resizeEnabled} class="accent-accent" />
          <span>Resize</span>
        </label>
        {#if options.resizeEnabled}
          <div class="grid grid-cols-2 gap-3 mb-2">
            <div>
              <label class="text-xs text-gray-500">
                Width
                <input type="number" bind:value={options.resizeWidth} class="w-full bg-surface-dark text-sm px-2 py-1 rounded mt-1" />
              </label>
            </div>
            <div>
              <label class="text-xs text-gray-500">
                Height
                <input type="number" bind:value={options.resizeHeight} class="w-full bg-surface-dark text-sm px-2 py-1 rounded mt-1" />
              </label>
            </div>
          </div>
          <label class="flex items-center gap-2 text-xs text-gray-500">
            <input type="checkbox" bind:checked={options.maintainAspect} class="accent-accent" />
            <span>Maintain aspect ratio</span>
          </label>
        {/if}
      </div>

      <div class="border-t border-surface-lighter pt-4">
        <label class="flex items-center gap-2 text-sm mb-2">
          <input type="checkbox" bind:checked={options.adjustmentsEnabled} class="accent-accent" />
          <span>Adjustments</span>
        </label>
        {#if options.adjustmentsEnabled}
          <div class="space-y-2">
            <div>
              <label class="text-xs text-gray-500 flex justify-between"><span>Brightness</span><span>{options.brightness}</span>
                <input type="range" min="-100" max="100" bind:value={options.brightness} class="w-full" />
              </label>
            </div>
            <div>
              <label class="text-xs text-gray-500 flex justify-between"><span>Contrast</span><span>{options.contrast}</span>
                <input type="range" min="-100" max="100" bind:value={options.contrast} class="w-full" />
              </label>
            </div>
            <div>
              <label class="text-xs text-gray-500 flex justify-between"><span>Saturation</span><span>{options.saturation}</span>
                <input type="range" min="-100" max="100" bind:value={options.saturation} class="w-full" />
              </label>
            </div>
          </div>
        {/if}
      </div>

      <div class="border-t border-surface-lighter pt-4">
        <span class="text-xs font-semibold uppercase tracking-wide text-gray-500 block mb-2">Output</span>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-gray-500">
              Format
              <select bind:value={options.format} class="w-full bg-surface-dark text-sm px-2 py-1 rounded mt-1">
                <option value="jpeg">JPEG</option>
                <option value="png">PNG</option>
                <option value="webp">WebP</option>
              </select>
            </label>
          </div>
          <div>
            <label class="text-xs text-gray-500">
              Quality: {options.quality}%
              <input type="range" min="10" max="100" bind:value={options.quality} class="w-full mt-1" />
            </label>
          </div>
        </div>
      </div>

      {#if processing}
        <div>
          <div class="w-full bg-surface-dark rounded-full h-2 overflow-hidden">
            <div class="bg-accent h-full transition-all" style="width: {progress}%"></div>
          </div>
          <p class="text-xs text-gray-500 text-center mt-1">{progress}%</p>
        </div>
      {/if}

      {#if results.length > 0}
        <div class="border-t border-surface-lighter pt-4">
          <div class="flex items-center justify-between mb-2">
            <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">Results ({results.filter(r => r.success).length}/{results.length})</span>
            <button
              class="px-3 py-1 rounded text-xs bg-accent text-surface-dark hover:bg-accent-hover"
              onclick={downloadAll}
              disabled={results.filter(r => r.success).length === 0}
            >Download All</button>
          </div>
          <div class="space-y-1 max-h-32 overflow-y-auto">
            {#each results as result}
              <div class="flex items-center justify-between text-xs px-2 py-1 rounded {result.success ? 'text-gray-400' : 'text-red-400'}">
                <span class="truncate">{result.filename}</span>
                <span>{result.success ? '✓' : '✕'}</span>
              </div>
            {/each}
          </div>
        </div>
      {/if}

      <div class="flex gap-2 pt-2">
        <button
          class="flex-1 px-4 py-2 rounded bg-accent text-surface-dark hover:bg-accent-hover disabled:opacity-30 text-sm font-medium"
          onclick={processAll}
          disabled={files.length === 0 || processing}
        >
          {processing ? 'Processing...' : 'Process'}
        </button>
        <button
          class="px-4 py-2 rounded hover:bg-surface-lighter text-gray-400 text-sm"
          onclick={onclose}
        >Close</button>
      </div>
    </div>
  </div>
</div>
