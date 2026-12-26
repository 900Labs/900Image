<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { editor } from './lib/stores/editor.svelte';
  import Toolbar from './lib/components/Toolbar.svelte';
  import CanvasArea from './lib/components/CanvasArea.svelte';
  import LayerPanel from './lib/components/LayerPanel.svelte';
  import AdjustmentsPanel from './lib/components/AdjustmentsPanel.svelte';
  import AdjustmentLayerPanel from './lib/components/AdjustmentLayerPanel.svelte';
  import FiltersPanel from './lib/components/FiltersPanel.svelte';
  import BrushSettings from './lib/components/BrushSettings.svelte';
  import TextSettings from './lib/components/TextSettings.svelte';
  import GradientSettings from './lib/components/GradientSettings.svelte';
  import FillSettings from './lib/components/FillSettings.svelte';
  import WandSettings from './lib/components/WandSettings.svelte';
  import ShapeSettings from './lib/components/ShapeSettings.svelte';
  import StatusBar from './lib/components/StatusBar.svelte';
  import Navigator from './lib/components/Navigator.svelte';
  import ExportDialog from './lib/components/ExportDialog.svelte';
  import ResizeDialog from './lib/components/ResizeDialog.svelte';
  import NewCanvasDialog from './lib/components/NewCanvasDialog.svelte';
  import AutosaveDialog from './lib/components/AutosaveDialog.svelte';
  import Toast from './lib/components/Toast.svelte';
  import ErrorBoundary from './lib/components/ErrorBoundary.svelte';
  import ImageInfoDialog from './lib/components/ImageInfoDialog.svelte';
  import RotateDialog from './lib/components/RotateDialog.svelte';
  import BatchDialog from './lib/components/BatchDialog.svelte';
  import PrintDialog from './lib/components/PrintDialog.svelte';
  import { toast } from './lib/stores/toast.svelte';
  import { i18n } from './lib/utils/i18n.svelte';
  import { readToolShortcuts, saveToolShortcuts, shortcutKey } from './lib/utils/shortcuts';
  import { PeriodicAutosave } from './lib/utils/periodic-autosave';
  import { loadRecovery } from './lib/utils/recovery-restore';
  import { BitmapRecovery } from './lib/utils/project';
  import { RecoverySession } from './lib/utils/recovery';
  import { clearAutosave, listAutosaves, type AutosaveEntry } from './lib/utils/storage';
  import { getErrorMessage } from './lib/utils/limits';

  type Dialog = 'export' | 'resize' | 'new' | 'rotate' | 'batch' | 'print' | 'info';

  let panelsOpen = $state(true);
  let toolShortcuts = $state(readToolShortcuts());

  function setToolShortcuts(enabled: boolean): void {
    toolShortcuts = enabled;
    saveToolShortcuts(enabled);
  }
  let dialog = $state<Dialog | null>(null);
  const recovery = new RecoverySession();
  let entries = $state.raw<AutosaveEntry[] | null>(null);
  let recoveryBusy = $state(false);
  let pendingSave = $state.raw<Promise<number> | null>(null);
  let returning = $state(false);
  let checkId = 0;
  const activeDialog = $derived(entries ? 'autosave' : dialog);
  let dialogHost: HTMLDivElement;
  let canvas: HTMLElement;
  let previousFocus: HTMLElement | null = null;
  let projectFileInput: HTMLInputElement;
  let autosaveFailureShown = false;

  function rememberFocus(target = document.activeElement) {
    previousFocus = target instanceof HTMLElement && target !== document.body ? target : null;
  }

  function openDialog(next: Dialog, trigger?: HTMLElement) {
    if (activeDialog) return;
    rememberFocus(trigger);
    dialog = next;
  }

  async function restoreFocus() {
    await tick();
    if (activeDialog) return;
    const target = previousFocus;
    previousFocus = null;
    if (target?.isConnected) target.focus({ preventScroll: true });
    if (!target || document.activeElement !== target) canvas?.focus({ preventScroll: true });
  }

  function closeDialog(expected = dialog) {
    if (dialog !== expected) return;
    dialog = null;
    void restoreFocus();
  }

  function dialogPanel() {
    return dialogHost?.querySelector<HTMLElement>('[role="dialog"]');
  }

  function dialogTabStops(panel: HTMLElement) {
    return Array.from(panel.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]'))
      .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled, input[type="hidden"]') &&
        !element.closest('[hidden], .hidden, [inert]'));
  }

  function focusDialog(panel: HTMLElement) {
    const stops = dialogTabStops(panel);
    const initial = stops.find((stop) => stop.hasAttribute('data-dialog-focus')) ?? stops[0] ?? panel;
    initial.focus({ preventScroll: true });
  }

  $effect(() => {
    if (!activeDialog) return;
    const busy = recoveryBusy;
    const panel = dialogPanel();
    if (!panel) return;
    if (busy) panel.focus({ preventScroll: true });
    else if (!panel.contains(document.activeElement) || document.activeElement === panel) focusDialog(panel);
  });

  function handleDialogFocus(e: FocusEvent) {
    if (!activeDialog) return;
    const panel = dialogPanel();
    if (panel && e.target instanceof Node && !panel.contains(e.target)) focusDialog(panel);
  }

  function handleDialogKeydown(e: KeyboardEvent) {
    if (!activeDialog) return;
    const panel = dialogPanel();
    if (!(e.target instanceof Node && panel?.contains(e.target))) e.stopImmediatePropagation();
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (activeDialog !== 'autosave') closeDialog();
      else if (returning && !recoveryBusy) closeRecovery();
    } else if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey) {
      if (!panel) return;
      const stops = dialogTabStops(panel);
      const edge = e.shiftKey ? stops[0] : stops.at(-1);
      const focused = document.activeElement;
      if (focused === edge || !stops.some((stop) => stop === focused)) {
        e.preventDefault();
        (e.shiftKey ? stops.at(-1) ?? panel : stops[0] ?? panel).focus();
      }
    }
  }

  function editingField(target: EventTarget | null) {
    return target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('input, textarea, select, [role="dialog"]') !== null);
  }

  function handleKeydown(e: KeyboardEvent) {
    if (activeDialog || e.defaultPrevented || e.isComposing || e.altKey || editingField(e.target)) return;
    const key = shortcutKey(e);
    if (e.metaKey || e.ctrlKey) {
      if (pendingSave && (key === 'z' || key === 'y' || key === 's')) {
        e.preventDefault();
        return;
      }
      if (key === 'z' && !e.shiftKey) editor.undo();
      else if (key === 'y' || (key === 'z' && e.shiftKey)) editor.redo();
      else if (key === 'e') openDialog('export');
      else if (key === 'c' && editor.selectionRect) editor.copySelection();
      else if (key === 'x' && editor.selectionRect) editor.cutSelection();
      else if (key === 'v' && editor.clipboard) editor.pasteClipboard(e.shiftKey);
      else if (key === 's') handleSaveProject();
      else if (key === '=' || key === '+') editor.zoomIn();
      else if (key === '-') editor.zoomOut();
      else if (key === '0') editor.actualSize();
      else if (key === "'") editor.toggleGrid();
      else return;
      e.preventDefault();
      return;
    }
    if (!toolShortcuts) return;
    const tools = {
      v: 'move', c: 'crop', b: 'brush', e: 'eraser', g: 'fill', d: 'gradient',
      i: 'eyedropper', s: 'clone', t: 'text', m: 'select', w: 'wand',
      r: 'rectangle', o: 'ellipse', l: 'line',
    } as const;
    if (Object.prototype.hasOwnProperty.call(tools, key)) editor.setTool(tools[key as keyof typeof tools]);
  }

  function handlePaste(e: ClipboardEvent) {
    if (activeDialog || e.defaultPrevented || editingField(e.target)) return;
    if (e.clipboardData?.items) {
      editor.pasteFromClipboard(e.clipboardData.items)
        .catch((error) => toast.error(`${i18n.t('toast.pasteFailed')}: ${getErrorMessage(error)}`));
    }
  }

  async function handleSaveProject() {
    if (pendingSave) return;
    const version = editor.changeVersion;
    try {
      pendingSave = editor.saveProject();
      const format = await pendingSave;
      if (version === editor.changeVersion) {
        toast.success(i18n.t(format === 3 ? 'toast.projectSavedV3' : format === 2 ? 'toast.projectSavedV2' : 'toast.projectSaved'));
      }
    } catch (error) {
      toast.error(`${i18n.t('toast.saveFailed')}: ${getErrorMessage(error)}`);
    } finally {
      pendingSave = null;
    }
  }

  function confirmReplacement(): boolean {
    if (editor.isDocumentEditPending) {
      toast.error(i18n.t('autosave.finishEdit'));
      return false;
    }
    return !editor.isDirty || window.confirm(i18n.t('autosave.replaceConfirm'));
  }

  function handleLoadProject() {
    projectFileInput.click();
  }

  async function handleProjectFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0 && !activeDialog && confirmReplacement()) {
      try {
        await editor.loadProject(input.files[0]);
        toast.success(i18n.t('toast.projectLoaded'));
      } catch (err) {
        toast.error(i18n.t('toast.loadFailed') + ': ' + getErrorMessage(err));
      }
    }
    input.value = '';
  }

  async function checkRecovery(manual = false, trigger?: HTMLElement) {
    const request = ++checkId;
    const version = editor.changeVersion;
    try {
      const available = await listAutosaves();
      if (request !== checkId || activeDialog || (!manual && (!available.length || version !== editor.changeVersion))) return;
      rememberFocus(trigger);
      returning = manual;
      entries = available;
    } catch (error) {
      if (request === checkId) toast.error(`${i18n.t('toast.checkFailed')} ${getErrorMessage(error)}`);
    }
  }

  function closeRecovery() {
    entries = null;
    void restoreFocus();
  }

  async function handleRestoreAutosave(entry: AutosaveEntry) {
    if (recoveryBusy || !confirmReplacement()) return;
    recoveryBusy = true;
    const version = editor.changeVersion;
    try {
      const project = await loadRecovery(entry);
      if (!project) {
        toast.error(i18n.t('autosave.changed'));
        entries = await listAutosaves();
        return;
      }
      try {
        if (version !== editor.changeVersion) throw new Error(i18n.t('autosave.pendingEdits'));
        await editor.restoreAutosave(project);
      } finally {
        if (project instanceof BitmapRecovery) project.close();
      }
      recovery.resume(editor, entry);
      closeRecovery();
    } catch (error) {
      toast.error(`${i18n.t('toast.restoreFailed')} ${getErrorMessage(error)}`);
    } finally {
      recoveryBusy = false;
    }
  }

  async function handleDiscardAutosave(entry: AutosaveEntry) {
    if (recoveryBusy || !window.confirm(i18n.t('autosave.discardConfirm'))) return;
    recoveryBusy = true;
    try {
      if (!await clearAutosave(entry.key, entry.savedAt)) {
        toast.error(i18n.t('autosave.discardFailed'));
        entries = await listAutosaves();
        return;
      }
      recovery.discarded(editor, entry);
      entries = entries?.filter(item => item.key !== entry.key) ?? [];
      if (entries.length === 0) closeRecovery();
    } catch (error) {
      toast.error(`${i18n.t('toast.checkFailed')} ${getErrorMessage(error)}`);
    } finally {
      recoveryBusy = false;
    }
  }

  async function checkpoint() {
    if (entries || !editor.layers.length) return;
    try {
      if (await recovery.checkpoint(editor)) {
        autosaveFailureShown = false;
        return;
      }
    } catch (error) {
      if (!autosaveFailureShown) toast.error(`${i18n.t('toast.autosaveFailed')} ${getErrorMessage(error)}`);
      autosaveFailureShown = true;
      return;
    }
    if (!autosaveFailureShown) toast.error(i18n.t('toast.autosaveFailed'));
    autosaveFailureShown = true;
  }

  // Register only while necessary. Browser policy controls whether the native
  // prompt can be shown, and a final asynchronous write is never guaranteed.
  $effect(() => {
    if (!editor.isDirty && !editor.isDocumentEditPending) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  onMount(() => {
    void checkRecovery();
    const autosave = new PeriodicAutosave(checkpoint);
    const periodic = () => {
      if (!entries && editor.layers.length) void autosave.periodic();
    };
    const timer = setInterval(() => {
      // Only periodic work waits. Page hide still checkpoints immediately.
      if (pendingSave) void pendingSave.then(periodic, periodic);
      else periodic();
    }, 30000);
    function saveOnExit() {
      void autosave.immediate();
    }
    function saveWhenHidden() {
      if (document.visibilityState === 'hidden') saveOnExit();
    }
    document.addEventListener('visibilitychange', saveWhenHidden);
    window.addEventListener('pagehide', saveOnExit);
    return () => {
      checkId++;
      clearInterval(timer);
      autosave.dispose();
      document.removeEventListener('visibilitychange', saveWhenHidden);
      window.removeEventListener('pagehide', saveOnExit);
    };
  });
</script>

<svelte:window onkeydowncapture={handleDialogKeydown} onfocusincapture={handleDialogFocus} onkeydown={handleKeydown} onpaste={handlePaste} />

<ErrorBoundary>
  <div class="editor-shell flex flex-col h-screen h-dvh w-screen bg-surface text-gray-200" inert={activeDialog !== null}>
    <a href="#editor-canvas" class="skip-link">{i18n.t('app.skip')}</a>
    <input bind:this={projectFileInput} type="file" accept=".json" class="hidden" onchange={handleProjectFileChange} />

    <Toolbar
      {toolShortcuts}
      onexport={(trigger) => openDialog('export', trigger)}
      onresize={(trigger) => openDialog('resize', trigger)}
      onnewcanvas={(trigger) => openDialog('new', trigger)}
      onrotate={(trigger) => openDialog('rotate', trigger)}
      onbatch={(trigger) => openDialog('batch', trigger)}
      onprint={(trigger) => openDialog('print', trigger)}
      savingProject={pendingSave !== null}
      onsaveproject={handleSaveProject}
      onloadproject={handleLoadProject}
      onrecover={(trigger) => checkRecovery(true, trigger)}
      canReplace={confirmReplacement}
      blocked={!!activeDialog}
    />

    <div class="flex flex-col md:flex-row flex-1 min-h-0 overflow-hidden">
      <main bind:this={canvas} id="editor-canvas" tabindex="-1" class="flex-1 min-h-0 min-w-0 relative overflow-hidden" aria-label={i18n.t('canvas.label')}>
        <CanvasArea />
        <Navigator />
      </main>

      <button class="panel-toggle md:hidden" aria-controls="editor-panels" aria-expanded={panelsOpen}
        onclick={() => { panelsOpen = !panelsOpen; }}>
        {i18n.t('app.inspector')} <span aria-hidden="true">{panelsOpen ? '▾' : '▴'}</span>
      </button>
      <aside id="editor-panels" aria-label={i18n.t('app.inspector')} class:hidden-panel={!panelsOpen}
        class="w-full shrink-0 md:w-64 bg-surface-light border-t md:border-t-0 md:border-l border-surface-lighter overflow-y-auto flex flex-col">
        {#if editor.tool === 'brush' || editor.tool === 'eraser' || editor.tool === 'clone'}
          <BrushSettings />
        {/if}
        {#if editor.tool === 'gradient'}
          <GradientSettings />
        {/if}
        {#if editor.tool === 'fill'}
          <FillSettings />
        {/if}
        {#if editor.tool === 'wand'}
          <WandSettings />
        {/if}
        {#if editor.tool === 'rectangle' || editor.tool === 'ellipse' || editor.tool === 'line'}
          <ShapeSettings />
        {/if}
        {#if editor.tool === 'text'}
          <TextSettings />
        {/if}
        {#if editor.activeLayer?.isAdjustment}
          <AdjustmentLayerPanel />
        {:else}
          <AdjustmentsPanel />
        {/if}
        <FiltersPanel />
        <LayerPanel />
      </aside>
    </div>

    <StatusBar oninfo={(trigger) => openDialog('info', trigger)} {toolShortcuts} onshortcuts={setToolShortcuts} />
  </div>
</ErrorBoundary>

<div bind:this={dialogHost} role="presentation" onkeydown={(event) => event.stopPropagation()}>
  {#if entries}
    <AutosaveDialog {entries} {returning} busy={recoveryBusy} onrestore={handleRestoreAutosave}
      ondiscard={handleDiscardAutosave} onskip={closeRecovery} />
  {:else if dialog === 'export'}
    <ExportDialog onclose={() => closeDialog('export')} />
  {:else if dialog === 'resize'}
    <ResizeDialog onclose={() => closeDialog('resize')} />
  {:else if dialog === 'new'}
    <NewCanvasDialog canReplace={confirmReplacement} onclose={() => closeDialog('new')} />
  {:else if dialog === 'rotate'}
    <RotateDialog onclose={() => closeDialog('rotate')} />
  {:else if dialog === 'batch'}
    <BatchDialog onclose={() => closeDialog('batch')} />
  {:else if dialog === 'print'}
    <PrintDialog onclose={() => closeDialog('print')} />
  {:else if dialog === 'info'}
    <ImageInfoDialog onclose={() => closeDialog('info')} />
  {/if}
</div>

<Toast />
