<script lang="ts">
  import { tick } from 'svelte';
  import { i18n } from '../utils/i18n.svelte';
  import { formatShortcut } from '../utils/shortcuts';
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
  let undoButton: HTMLButtonElement;
  let redoButton: HTMLButtonElement;

  interface Props {
    onexport?: (trigger: HTMLButtonElement) => void;
    onresize?: (trigger: HTMLButtonElement) => void;
    onnewcanvas?: (trigger: HTMLButtonElement) => void;
    onsaveproject?: () => void;
    savingProject?: boolean;
    onloadproject?: () => void;
    onrecover?: (trigger: HTMLButtonElement) => void;
    canReplace?: () => boolean;
    blocked?: boolean;
    toolShortcuts?: boolean;
    onrotate?: (trigger: HTMLButtonElement) => void;
    onbatch?: (trigger: HTMLButtonElement) => void;
    onprint?: (trigger: HTMLButtonElement) => void;
  }

  let { onexport, onresize, onnewcanvas, onsaveproject, savingProject = false, onloadproject, onrotate, onbatch, onprint, onrecover, canReplace, blocked, toolShortcuts = true }: Props = $props();

  const tools: { id: ToolType; shortcut: string; icon: string }[] = [
    { id: 'move', shortcut: 'V', icon: '↖' },
    { id: 'crop', shortcut: 'C', icon: '⬚' },
    { id: 'brush', shortcut: 'B', icon: '✏' },
    { id: 'eraser', shortcut: 'E', icon: '⌫' },
    { id: 'fill', shortcut: 'G', icon: '⬛' },
    { id: 'gradient', shortcut: 'D', icon: '◩' },
    { id: 'eyedropper', shortcut: 'I', icon: '◉' },
    { id: 'clone', shortcut: 'S', icon: '⬮' },
    { id: 'text', shortcut: 'T', icon: 'T' },
    { id: 'select', shortcut: 'M', icon: '▭' },
    { id: 'wand', shortcut: 'W', icon: '✦' },
    { id: 'rectangle', shortcut: 'R', icon: '▭' },
    { id: 'ellipse', shortcut: 'O', icon: '◯' },
    { id: 'line', shortcut: 'L', icon: '╱' },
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
    if (!blocked && e.dataTransfer?.files) {
      await loadFiles(Array.from(e.dataTransfer.files));
    }
  }

  async function loadFiles(files: File[]) {
    const importableFiles = files.filter(isImportableFile);
    const unsupportedCount = files.length - importableFiles.length;
    if (unsupportedCount > 0) {
      toast.error(i18n.t('toast.skippedUnsupported', { count: unsupportedCount }));
    }

    const selectedFiles = importableFiles.slice(0, LIMITS.maxBatchFiles);
    if (importableFiles.length > LIMITS.maxBatchFiles) {
      toast.error(i18n.t('toast.importFileLimit', { limit: LIMITS.maxBatchFiles, count: importableFiles.length - LIMITS.maxBatchFiles }));
    }

    for (const file of selectedFiles) {
      if (blocked || (isPsdFile(file) && canReplace && !canReplace())) break;
      if (!isPsdFile(file) && editor.layers.length >= LIMITS.maxLayers) {
        toast.error(i18n.t('toast.importLayerLimit', { limit: LIMITS.maxLayers }));
        break;
      }
      const status = await loadDroppedFile(file);
      if (status === 'resource-limit') {
        toast.error(i18n.t('toast.importMemoryLimit'));
        break;
      }
    }
  }

  async function loadDroppedFile(file: File): Promise<'loaded' | 'skipped' | 'resource-limit'> {
    try {
      if (isPsdFile(file)) {
        const notice = await editor.loadPsd(file);
        if (notice) {
          const key = notice === 'composite' ? 'toast.psdComposite' : 'toast.psdApproximate';
          toast.info(i18n.t(key, { name: file.name }));
          return 'loaded';
        }
      } else if (isRasterImageFile(file)) {
        await editor.addImageLayer(file);
      } else {
        throw new Error(i18n.t('toast.unsupportedFile'));
      }
      toast.success(i18n.t('toast.fileLoaded', { name: file.name }));
      return 'loaded';
    } catch (error) {
      toast.error(i18n.t('toast.fileLoadFailed', { name: file.name, detail: getErrorMessage(error) }));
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

  async function activateHistory(action: 'undo' | 'redo', event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    const trigger = event.currentTarget;
    editor[action]();
    if (event.detail !== 0) return;
    await tick();
    if (!trigger.disabled || !trigger.isConnected) return;
    if (document.activeElement !== trigger && document.activeElement !== document.body) return;

    const opposite = action === 'undo' ? redoButton : undoButton;
    if (!opposite.disabled) opposite.focus();
    else document.getElementById('editor-canvas')?.focus({ preventScroll: true });
  }
</script>

<svelte:window ondrop={handleDrop} ondragover={(e) => e.preventDefault()} />

<header class="flex shrink-0 items-center gap-2 overflow-x-auto px-3 py-2 bg-surface-dark border-b border-surface-lighter">
  <div class="hidden md:flex items-center gap-2 mr-4">
    <img src="/favicon.svg" alt="" class="w-6 h-6" />
    <h1 class="font-semibold text-sm">{i18n.t('app.title')}</h1>
  </div>
  <h1 class="sr-only md:hidden">{i18n.t('app.title')}</h1>

  <div class="flex items-center gap-1">
    {#each tools as t}
      {@const label = i18n.t(`tool.${t.id}`)}
      <button
        class="px-3 py-1.5 rounded text-sm transition-colors {editor.tool === t.id ? 'bg-accent text-surface-dark' : 'hover:bg-surface-lighter text-gray-400'}"
        title={toolShortcuts ? i18n.t('shortcut.hint', { label, shortcut: t.shortcut }) : label}
        aria-label={label}
        aria-keyshortcuts={toolShortcuts ? t.shortcut : undefined}
        aria-pressed={editor.tool === t.id}
        onclick={() => editor.setTool(t.id)}
      >
        <span class="text-base">{t.icon}</span>
      </button>
    {/each}
  </div>

  <div class="w-px h-6 bg-surface-lighter mx-1"></div>

  <button
    bind:this={undoButton}
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={(event) => activateHistory('undo', event)}
    disabled={savingProject || !editor.canUndo}
    title={i18n.t('shortcut.hint', { label: i18n.t('action.undo'), shortcut: formatShortcut('Ctrl+Z') })}
    aria-keyshortcuts="Control+Z Meta+Z"
    aria-label={i18n.t('action.undo')}
  >↶</button>
  <button
    bind:this={redoButton}
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={(event) => activateHistory('redo', event)}
    disabled={savingProject || !editor.canRedo}
    title={i18n.t('shortcut.hint', { label: i18n.t('action.redo'), shortcut: formatShortcut('Ctrl+Shift+Z') })}
    aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y"
    aria-label={i18n.t('action.redo')}
  >↷</button>

  <div class="w-px h-6 bg-surface-lighter mx-1"></div>

  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.rotate90(false)}
    disabled={!editor.hasImage}
    title={i18n.t('action.rotateCcw')}
    aria-label={i18n.t('action.rotateCcw')}
  >↺</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.rotate90(true)}
    disabled={!editor.hasImage}
    title={i18n.t('action.rotateCw')}
    aria-label={i18n.t('action.rotateCw')}
  >↻</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.flipHorizontal()}
    disabled={!editor.hasImage}
    title={i18n.t('action.flipH')}
    aria-label={i18n.t('action.flipH')}
  >⇋</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => editor.flipVertical()}
    disabled={!editor.hasImage}
    title={i18n.t('action.flipV')}
    aria-label={i18n.t('action.flipV')}
  >⇵</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={(event) => onrotate?.(event.currentTarget)}
    disabled={!editor.hasImage}
    title={i18n.t('action.freeRotate')}
    aria-label={i18n.t('action.freeRotate')}
    aria-haspopup="dialog"
  >⟲</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors"
    onclick={(event) => onbatch?.(event.currentTarget)}
    title={i18n.t('batch.title')}
    aria-label={i18n.t('batch.title')}
    aria-haspopup="dialog"
  >⚙</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={(event) => onprint?.(event.currentTarget)}
    disabled={!editor.hasImage}
    title={i18n.t('print.title')}
    aria-label={i18n.t('print.title')}
    aria-haspopup="dialog"
  >⎙</button>

  <div class="flex-1"></div>

  <input bind:this={fileInput} type="file" accept={fileAccept} multiple class="hidden" onchange={handleFileChange} />

  {#if editor.isDirty}<span id="unsaved-status" hidden>{i18n.t('autosave.unsaved')}</span>{/if}
  <button class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors" onclick={openFile}>{i18n.t('action.open')}</button>
  <button class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors" aria-haspopup="dialog" onclick={(event) => onnewcanvas?.(event.currentTarget)}>{i18n.t('action.new')}</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={() => { if (!savingProject) onsaveproject?.(); }}
    aria-busy={savingProject || undefined}
    aria-disabled={savingProject || undefined}
    disabled={!editor.hasImage}
    aria-describedby={editor.isDirty ? 'unsaved-status' : undefined}
    title={i18n.t('shortcut.hint', { label: i18n.t('action.saveProject'), shortcut: formatShortcut('Ctrl+S') })}
    aria-keyshortcuts="Control+S Meta+S"
  >{i18n.t('action.save')}{#if editor.isDirty}<span aria-hidden="true" class="text-accent"> •</span>{/if}</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors"
    onclick={() => onloadproject?.()}
    title={i18n.t('action.loadProject')}
  >{i18n.t('action.load')}</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400"
    title={i18n.t('autosave.recover')}
    aria-label={i18n.t('autosave.recover')}
    aria-haspopup="dialog"
    onclick={(event) => onrecover?.(event.currentTarget)}
  >↺</button>
  <button
    class="px-3 py-1.5 rounded text-sm hover:bg-surface-lighter text-gray-400 transition-colors disabled:opacity-30"
    onclick={(event) => onresize?.(event.currentTarget)}
    disabled={!editor.hasImage}
    aria-haspopup="dialog"
  >{i18n.t('export.resize')}</button>
  <button
    class="px-3 py-1.5 rounded text-sm bg-accent text-surface-dark hover:bg-accent-hover transition-colors disabled:opacity-30 font-medium"
    onclick={(event) => onexport?.(event.currentTarget)}
    disabled={!editor.hasImage}
    title={i18n.t('shortcut.hint', { label: i18n.t('action.export'), shortcut: formatShortcut('Ctrl+E') })}
    aria-keyshortcuts="Control+E Meta+E"
    aria-haspopup="dialog"
  >{i18n.t('action.export')}</button>
</header>
