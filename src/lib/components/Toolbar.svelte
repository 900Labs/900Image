<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import type { ToolType } from '../types';
  import { toast } from '../stores/toast.svelte';
  import {
    LIMITS,
    ResourceLimitError,
    SUPPORTED_IMAGE_EXTENSIONS,
    SUPPORTED_IMAGE_MIME_TYPES,
    getErrorMessage,
    isSupportedImageFile,
  } from '../utils/limits';

  let fileInput: HTMLInputElement;

  interface Props {
    onexport?: () => void;
    onresize?: () => void;
    onnewcanvas?: () => void;
    onsaveproject?: () => void;
    onloadproject?: () => void;
    onrotate?: () => void;
    onbatch?: () => void;
    onprint?: () => void;
  }

  let { onexport, onresize, onnewcanvas, onsaveproject, onloadproject, onrotate, onbatch, onprint }: Props = $props();

  const tools: { id: ToolType; label: string; icon: string }[] = [
    { id: 'move', label: 'Move (V)', icon: '↖' },
    { id: 'crop', label: 'Crop (C)', icon: '⬚' },
    { id: 'brush', label: 'Brush (B)', icon: '✏' },
    { id: 'eraser', label: 'Eraser (E)', icon: '⌫' },
    { id: 'fill', label: 'Fill (G)', icon: '⬛' },
    { id: 'eyedropper', label: 'Eyedropper (I)', icon: '◉' },
    { id: 'clone', label: 'Clone Stamp (S)', icon: '⬮' },
    { id: 'text', label: 'Text (T)', icon: 'T' },
    { id: 'select', label: 'Select (M)', icon: '▭' },
    { id: 'wand', label: 'Magic Wand (W)', icon: '✦' },
    { id: 'rectangle', label: 'Rectangle (R)', icon: '▭' },
    { id: 'ellipse', label: 'Ellipse (O)', icon: '◯' },
    { id: 'line', label: 'Line (L)', icon: '╱' },
  ];

  const fileAccept = [
    ...SUPPORTED_IMAGE_MIME_TYPES,
    ...SUPPORTED_IMAGE_EXTENSIONS,
    'image/vnd.adobe.photoshop',
    '.psd',
  ].join(',');

  function openFile() {
    fileInput.click();
  }

  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      await loadFiles(Array.from(input.files));
    }
    input.value = '';
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    if (e.dataTransfer?.files) {
      await loadFiles(Array.from(e.dataTransfer.files));
    }
  }

  async function loadFiles(files: File[]) {
    const importableFiles = files.filter(isImportableFile);
    const unsupportedCount = files.length - importableFiles.length;
    if (unsupportedCount > 0) {
      toast.error(`${unsupportedCount} unsupported file${unsupportedCount === 1 ? '' : 's'} skipped.`);
    }

    const selectedFiles = importableFiles.slice(0, LIMITS.maxBatchFiles);
    if (importableFiles.length > LIMITS.maxBatchFiles) {
      toast.error(`Import limit is ${LIMITS.maxBatchFiles} files. ${importableFiles.length - LIMITS.maxBatchFiles} extra file(s) were skipped.`);
    }

    for (const file of selectedFiles) {
      if (editor.layers.length >= LIMITS.maxLayers) {
        toast.error(`Layer limit is ${LIMITS.maxLayers}. Remaining files were skipped.`);
        break;
      }
      const status = await loadDroppedFile(file);
      if (status === 'resource-limit') {
        toast.error('Import stopped to keep this document within the safe memory budget.');
        break;
      }
    }
  }

  async function loadDroppedFile(file: File): Promise<'loaded' | 'skipped' | 'resource-limit'> {
    try {
      if (isPsdFile(file)) {
        await editor.loadPsd(file);
      } else if (isRasterImageFile(file)) {
        await editor.addImageLayer(file);
      } else {
        throw new Error('Unsupported file type.');
      }
      toast.success(`${file.name} loaded`);
      return 'loaded';
    } catch (error) {
      toast.error(`Could not load ${file.name}: ${getErrorMessage(error)}`);
      return error instanceof ResourceLimitError ? 'resource-limit' : 'skipped';
    }
  }

  function isPsdFile(file: File): boolean {
    return file.type.toLowerCase() === 'image/vnd.adobe.photoshop' || file.name.toLowerCase().endsWith('.psd');
  }

  function isRasterImageFile(file: File): boolean {
    return isSupportedImageFile(file);
  }

  function isImportableFile(file: File): boolean {
    return isPsdFile(file) || isRasterImageFile(file);
  }
</script>

<svelte:window ondrop={handleDrop} ondragover={(e) => e.preventDefault()} />

<header class="flex shrink-0 items-center gap-2 overflow-x-auto px-3 py-2 bg-surface-dark border-b border-surface-lighter">
  <div class="flex items-center gap-2 mr-4">
    <img src="/favicon.svg" alt="900Image" class="w-6 h-6" />
    <span class="font-semibold text-sm">900Image</span>
  </div>

  <div class="flex items-center gap-1">
    {#each tools as t}
      <button
        class="px-3 py-1.5 rounded text-sm transition-colors {editor.tool === t.id ? 'bg-accent text-surface-dark' : 'hover:bg-surface-lighter text-gray-400'}"
        title={t.label}
        aria-label={t.label}
        onclick={() => editor.setTool(t.id)}
      >
        <span class="text-base">{t.icon}</span>
      </button>
    {/each}
  </div>

  <div class="w-px h-6 bg-surface-lighter mx-1"></div>

  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.undo()}
    disabled={!editor.canUndo}
    title="Undo (Ctrl+Z)"
    aria-label="Undo"
  >↶</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.redo()}
    disabled={!editor.canRedo}
    title="Redo (Ctrl+Shift+Z)"
    aria-label="Redo"
  >↷</button>

  <div class="w-px h-6 bg-surface-lighter mx-1"></div>

  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.rotate90(false)}
    disabled={!editor.hasImage}
    title="Rotate 90 CCW"
    aria-label="Rotate 90 counterclockwise"
  >↺</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.rotate90(true)}
    disabled={!editor.hasImage}
    title="Rotate 90 CW"
    aria-label="Rotate 90 clockwise"
  >↻</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.flipHorizontal()}
    disabled={!editor.hasImage}
    title="Flip Horizontal"
    aria-label="Flip horizontal"
  >⇋</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.flipVertical()}
    disabled={!editor.hasImage}
    title="Flip Vertical"
    aria-label="Flip vertical"
  >⇵</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => onrotate?.()}
    disabled={!editor.hasImage}
    title="Free Rotate"
    aria-label="Free rotate"
  >⟲</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors"
    onclick={() => onbatch?.()}
    title="Batch Process"
    aria-label="Batch process multiple files"
  >⚙</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => onprint?.()}
    disabled={!editor.hasImage}
    title="Print"
    aria-label="Print"
  >⎙</button>

  <div class="flex-1"></div>

  <input bind:this={fileInput} type="file" accept={fileAccept} multiple class="hidden" onchange={handleFileChange} />

  <button class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors" onclick={openFile}>Open</button>
  <button class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors" onclick={() => onnewcanvas?.()}>New</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => onsaveproject?.()}
    disabled={!editor.hasImage}
    title="Save Project (Ctrl+S)"
  >Save</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors"
    onclick={() => onloadproject?.()}
    title="Load Project"
  >Load</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => onresize?.()}
    disabled={!editor.hasImage}
  >Resize</button>
  <button
    class="px-3 py-1.5 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover transition-colors disabled:opacity-30 font-medium"
    onclick={() => onexport?.()}
    disabled={!editor.hasImage}
  >Export</button>
</header>
