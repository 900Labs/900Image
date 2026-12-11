<script lang="ts">
  import { editor } from './lib/stores/editor.svelte';
  import Toolbar from './lib/components/Toolbar.svelte';
  import CanvasArea from './lib/components/CanvasArea.svelte';
  import LayerPanel from './lib/components/LayerPanel.svelte';
  import AdjustmentsPanel from './lib/components/AdjustmentsPanel.svelte';
  import AdjustmentLayerPanel from './lib/components/AdjustmentLayerPanel.svelte';
  import FiltersPanel from './lib/components/FiltersPanel.svelte';
  import BrushSettings from './lib/components/BrushSettings.svelte';
  import TextSettings from './lib/components/TextSettings.svelte';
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

  let showExport = $state(false);
  let showResize = $state(false);
  let showNewCanvas = $state(false);
  let showRotate = $state(false);
  let showBatch = $state(false);
  let showPrint = $state(false);
  let autosaveProject = $state<ProjectFile | null>(null);
  let projectFileInput: HTMLInputElement;
  let autosaveFailureShown = false;

  function handleKeydown(e: KeyboardEvent) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const cmd = e.metaKey || e.ctrlKey;
    if (cmd && e.key === 'z' && !e.shiftKey) { e.preventDefault(); editor.undo(); }
    else if (cmd && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); editor.redo(); }
    else if (cmd && e.key === 'e') { e.preventDefault(); showExport = true; }
    else if (cmd && e.key === 'c' && editor.selectionRect) { e.preventDefault(); editor.copySelection(); }
    else if (cmd && e.key === 'x' && editor.selectionRect) { e.preventDefault(); editor.cutSelection(); }
    else if (cmd && e.key === 'v' && editor.clipboard) { e.preventDefault(); editor.pasteClipboard(e.shiftKey); }
    else if (cmd && e.key === 's') { e.preventDefault(); handleSaveProject(); }
    else if (cmd && (e.key === '=' || e.key === '+')) { e.preventDefault(); editor.zoomIn(); }
    else if (cmd && e.key === '-') { e.preventDefault(); editor.zoomOut(); }
    else if (cmd && e.key === '0') { e.preventDefault(); editor.actualSize(); }
    else if (cmd && e.key === "'") { e.preventDefault(); editor.toggleGrid(); }
    else if (e.key === 'v') { editor.setTool('move'); }
    else if (e.key === 'c') { editor.setTool('crop'); }
    else if (e.key === 'b') { editor.setTool('brush'); }
    else if (e.key === 'e') { editor.setTool('eraser'); }
    else if (e.key === 'g') { editor.setTool('fill'); }
    else if (e.key === 'i') { editor.setTool('eyedropper'); }
    else if (e.key === 's' && !cmd) { editor.setTool('clone'); }
    else if (e.key === 't') { editor.setTool('text'); }
    else if (e.key === 'm') { editor.setTool('select'); }
    else if (e.key === 'w') { editor.setTool('wand'); }
    else if (e.key === 'r') { editor.setTool('rectangle'); }
    else if (e.key === 'o') { editor.setTool('ellipse'); }
    else if (e.key === 'l') { editor.setTool('line'); }
  }

  function handlePaste(e: ClipboardEvent) {
    if (e.clipboardData?.items) {
      editor.pasteFromClipboard(e.clipboardData.items)
        .catch((error) => toast.error(`Paste failed: ${getErrorMessage(error)}`));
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
      autosaveProject = project;
    }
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
            toast.error('Autosave failed. Save a project file to avoid losing work.');
          }
        })
        .catch((error) => {
          if (!autosaveFailureShown) {
            autosaveFailureShown = true;
            toast.error(`Autosave failed: ${getErrorMessage(error)}`);
          }
        });
    }, 30000);
  }

  async function handleRestoreAutosave() {
    if (autosaveProject) {
      try {
        await editor.restoreAutosave(autosaveProject);
      } catch (error) {
        toast.error(`Could not restore autosave: ${getErrorMessage(error)}`);
      }
    }
    autosaveProject = null;
    startAutosave();
  }

  function handleDiscardAutosave() {
    editor.discardAutosave();
    autosaveProject = null;
    startAutosave();
  }

  function handleKeydownWrapper(e: KeyboardEvent) {
    handleKeydown(e);
  }

  $effect(() => {
    checkAutosave()
      .catch((error) => toast.error(`Autosave check failed: ${getErrorMessage(error)}`));
    startAutosave();
    return () => {
      autosaveCheckId++;
      stopAutosave();
    };
  });
</script>

<svelte:window onkeydown={handleKeydownWrapper} onpaste={handlePaste} />

<ErrorBoundary>
  <input bind:this={projectFileInput} type="file" accept=".json" class="hidden" onchange={handleProjectFileChange} />

  <div class="flex flex-col h-screen h-dvh w-screen bg-surface text-gray-200">
    <Toolbar
      onexport={() => { showExport = true; }}
      onresize={() => { showResize = true; }}
      onnewcanvas={() => { showNewCanvas = true; }}
      onrotate={() => { showRotate = true; }}
      onbatch={() => { showBatch = true; }}
      onprint={() => { showPrint = true; }}
      onsaveproject={handleSaveProject}
      onloadproject={handleLoadProject}
    />

    <div class="flex flex-col md:flex-row flex-1 min-h-0 overflow-hidden">
      <div class="flex-1 min-h-0 relative overflow-hidden">
        <CanvasArea />
        <Navigator />
      </div>

      <div class="w-full h-64 shrink-0 md:w-64 md:h-auto bg-surface-light border-t md:border-t-0 md:border-l border-surface-lighter overflow-y-auto flex flex-col">
        {#if editor.tool === 'brush' || editor.tool === 'eraser' || editor.tool === 'clone'}
          <BrushSettings />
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
      </div>
    </div>

    <StatusBar />
  </div>
</ErrorBoundary>

{#if showExport}
  <ExportDialog onclose={() => { showExport = false; }} />
{/if}

{#if showResize}
  <ResizeDialog onclose={() => { showResize = false; }} />
{/if}

{#if showNewCanvas}
  <NewCanvasDialog onclose={() => { showNewCanvas = false; }} />
{/if}

{#if showRotate}
  <RotateDialog onclose={() => { showRotate = false; }} />
{/if}

{#if showBatch}
  <BatchDialog onclose={() => { showBatch = false; }} />
{/if}

{#if showPrint}
  <PrintDialog onclose={() => { showPrint = false; }} />
{/if}

{#if autosaveProject}
  <AutosaveDialog
    project={autosaveProject}
    onrestore={handleRestoreAutosave}
    ondiscard={handleDiscardAutosave}
  />
{/if}

<Toast />
<ImageInfoDialog />
