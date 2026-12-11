<script lang="ts">
  import { tick } from 'svelte';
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
  import type { ProjectFile } from './lib/utils/project';
  import { getErrorMessage } from './lib/utils/limits';

  type Dialog = 'export' | 'resize' | 'new' | 'rotate' | 'batch' | 'print' | 'info';

  let panelsOpen = $state(true);
  let dialog = $state<Dialog | null>(null);
  let autosaveProject = $state<ProjectFile | null>(null);
  const activeDialog = $derived(autosaveProject ? 'autosave' : dialog);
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
    const target = previousFocus?.isConnected && !previousFocus.matches(':disabled') ? previousFocus : canvas;
    target?.focus({ preventScroll: true });
    previousFocus = null;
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

  $effect(() => {
    if (!activeDialog) return;
    const panel = dialogPanel();
    if (!panel) return;
    panel.setAttribute('aria-modal', 'true');
    const initial = panel.querySelector<HTMLElement>('[data-dialog-focus]') ?? dialogTabStops(panel)[0] ?? panel;
    initial.focus({ preventScroll: true });
  });

  function handleDialogKeydown(e: KeyboardEvent) {
    if (!activeDialog) return;
    const panel = dialogPanel();
    if (!(e.target instanceof Node && panel?.contains(e.target))) e.stopImmediatePropagation();
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (activeDialog !== 'autosave') closeDialog();
    } else if (e.key === 'Tab') {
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
    const key = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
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

  function handleSaveProject() {
    editor.saveProject()
      .then(() => toast.success(i18n.t('toast.projectSaved')))
      .catch((error) => toast.error(`${i18n.t('toast.saveFailed')}: ${getErrorMessage(error)}`));
  }

  function handleLoadProject() {
    projectFileInput.click();
  }

  async function handleProjectFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      try {
        await editor.loadProject(input.files[0]);
        toast.success(i18n.t('toast.projectLoaded'));
      } catch (err) {
        toast.error(i18n.t('toast.loadFailed') + ': ' + getErrorMessage(err));
      }
    }
    input.value = '';
  }

  let autosaveTimer: ReturnType<typeof setInterval> | null = null;
  let autosaveCheckId = 0;

  async function checkAutosave() {
    const checkId = ++autosaveCheckId;
    const project = await editor.checkAutosave();
    if (checkId !== autosaveCheckId) return;
    if (project) {
      if (!activeDialog) rememberFocus();
      autosaveProject = project;
    } else startAutosave();
  }

  function stopAutosave() {
    if (autosaveTimer) {
      clearInterval(autosaveTimer);
      autosaveTimer = null;
    }
  }

  function startAutosave() {
    stopAutosave();
    autosaveTimer = setInterval(() => {
      editor.autosave()
        .then((ok) => {
          if (ok) autosaveFailureShown = false;
          else if (!autosaveFailureShown) {
            autosaveFailureShown = true;
            toast.error(i18n.t('toast.autosaveFailed'));
          }
        })
        .catch((error) => {
          if (!autosaveFailureShown) {
            autosaveFailureShown = true;
            toast.error(`${i18n.t('toast.autosaveFailed')} ${getErrorMessage(error)}`);
          }
        });
    }, 30000);
  }

  async function handleRestoreAutosave() {
    if (autosaveProject) {
      try {
        await editor.restoreAutosave(autosaveProject);
      } catch (error) {
        toast.error(`${i18n.t('toast.restoreFailed')} ${getErrorMessage(error)}`);
        return;
      }
    }
    autosaveProject = null;
    void restoreFocus();
    startAutosave();
  }

  function handleDiscardAutosave() {
    editor.discardAutosave();
    autosaveProject = null;
    void restoreFocus();
    startAutosave();
  }

  $effect(() => {
    checkAutosave()
      .catch((error) => toast.error(`${i18n.t('toast.checkFailed')} ${getErrorMessage(error)}`));
    return () => {
      autosaveCheckId++;
      stopAutosave();
    };
  });
</script>

<svelte:window onkeydowncapture={handleDialogKeydown} onkeydown={handleKeydown} onpaste={handlePaste} />

<ErrorBoundary>
  <div class="editor-shell flex flex-col h-screen h-dvh w-screen bg-surface text-gray-200" inert={activeDialog !== null}>
    <a href="#editor-canvas" class="skip-link">{i18n.t('app.skip')}</a>
    <input bind:this={projectFileInput} type="file" accept=".json" class="hidden" onchange={handleProjectFileChange} />

    <Toolbar
      onexport={() => openDialog('export')}
      onresize={() => openDialog('resize')}
      onnewcanvas={() => openDialog('new')}
      onrotate={() => openDialog('rotate')}
      onbatch={() => openDialog('batch')}
      onprint={() => openDialog('print')}
      onsaveproject={handleSaveProject}
      onloadproject={handleLoadProject}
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

    <StatusBar oninfo={(trigger) => openDialog('info', trigger)} />
  </div>
</ErrorBoundary>

<div bind:this={dialogHost} role="presentation" onkeydown={(event) => event.stopPropagation()}>
  {#if autosaveProject}
    <AutosaveDialog project={autosaveProject} onrestore={handleRestoreAutosave} ondiscard={handleDiscardAutosave} />
  {:else if dialog === 'export'}
    <ExportDialog onclose={() => closeDialog('export')} />
  {:else if dialog === 'resize'}
    <ResizeDialog onclose={() => closeDialog('resize')} />
  {:else if dialog === 'new'}
    <NewCanvasDialog onclose={() => closeDialog('new')} />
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
