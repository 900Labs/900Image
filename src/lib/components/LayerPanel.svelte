<script lang="ts">
  import { tick } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import { i18n } from '../utils/i18n.svelte';
  import { LIMITS, getErrorMessage } from '../utils/limits';
  import { toast } from '../stores/toast.svelte';
  import { BLEND_MODES } from '../types';
  import type { Layer } from '../types';

  let editingId: string | null = $state(null);
  let editName = $state('');
  let opacityPreviewStart: { id: string; opacity: number } | null = null;
  let layerList = $state<HTMLDivElement>();
  let addLayerButton = $state<HTMLButtonElement>();
  let addMaskButton = $state<HTMLButtonElement>();
  let maskPaintButton = $state<HTMLButtonElement>();
  let maskToggleButton = $state<HTMLButtonElement>();

  function focusName(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  function startEdit(layer: Layer) {
    editingId = layer.id;
    editName = layer.name;
  }

  function commitEdit() {
    if (editingId) {
      editor.renameLayer(editingId, editName);
      editingId = null;
    }
  }

  async function onLayerKeydown(e: KeyboardEvent & { currentTarget: HTMLButtonElement }, layer: Layer, index: number) {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'F2' && !e.altKey) {
      e.preventDefault();
      startEdit(layer);
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const row = e.currentTarget;
      editor.moveLayer(index, index + (e.key === 'ArrowUp' ? 1 : -1));
      await tick();
      row.focus();
    }
  }

  async function addMask(e: MouseEvent) {
    editor.addLayerMask();
    if (e.detail !== 0) return;
    await tick();
    (maskPaintButton ?? maskToggleButton)?.focus();
  }

  async function removeMask(e: MouseEvent) {
    editor.removeLayerMask();
    if (e.detail !== 0) return;
    await tick();
    addMaskButton?.focus();
  }

  async function focusAfterDisabled(e: MouseEvent & { currentTarget: HTMLButtonElement }) {
    if (e.detail !== 0) return;
    const action = e.currentTarget;
    await tick();
    if (!action.disabled) return;
    const selected = layerList?.querySelector<HTMLButtonElement>('[draggable=true][aria-pressed=true]:not([hidden])');
    (selected ?? addLayerButton)?.focus();
  }

  function handleDragStart(e: DragEvent, index: number) {
    e.dataTransfer?.setData('text/plain', String(index));
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
  }

  function handleDrop(e: DragEvent, targetIndex: number) {
    e.preventDefault();
    const fromIndex = parseInt(e.dataTransfer?.getData('text/plain') ?? '-1');
    if (fromIndex >= 0) {
      editor.moveLayer(fromIndex, targetIndex);
    }
  }

  function mergeDown() {
    try {
      editor.mergeDown();
    } catch (error) {
      toast.error(getErrorMessage(error));
    }
  }

  function onBlendChange(e: Event) {
    const value = (e.target as HTMLSelectElement).value as Layer['blendMode'];
    if (editor.activeLayerId) {
      editor.setLayerBlendMode(editor.activeLayerId, value);
    }
  }

  function beginOpacityPreview() {
    if (!editor.activeLayerId || !editor.activeLayer) return;
    if (opacityPreviewStart?.id === editor.activeLayerId) return;
    opacityPreviewStart = {
      id: editor.activeLayerId,
      opacity: editor.activeLayer.opacity,
    };
  }

  function onOpacityInput(e: Event) {
    const value = parseFloat((e.target as HTMLInputElement).value) / 100;
    if (editor.activeLayerId) {
      beginOpacityPreview();
      editor.previewLayerOpacity(editor.activeLayerId, value);
    }
  }

  function commitOpacity(e: Event) {
    const value = parseFloat((e.target as HTMLInputElement).value) / 100;
    const id = opacityPreviewStart?.id ?? editor.activeLayerId;
    if (id) {
      editor.commitLayerOpacity(id, value, opacityPreviewStart?.opacity);
    }
    opacityPreviewStart = null;
  }
</script>

<div class="border-t border-surface-lighter">
  <div class="px-3 py-2 flex flex-wrap gap-y-1 items-center justify-between">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">{i18n.t('layer.title')}</span>
    <div class="flex flex-wrap gap-1">
      <button
        bind:this={addLayerButton}
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.addBlankLayer()}
        disabled={!editor.hasImage}
        title={i18n.t('layer.add')}
        aria-label={i18n.t('layer.add')}
      >+</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.duplicateActiveLayer()}
        disabled={!editor.activeLayer}
        title={i18n.t('layer.duplicate')}
        aria-label={i18n.t('layer.duplicate')}
      >⎘</button>
      <button
        bind:this={addMaskButton}
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={addMask}
        disabled={!editor.activeLayer || (editor.activeLayer.mask !== null)}
        title={i18n.t('layer.maskAdd')}
        aria-label={i18n.t('layer.maskAdd')}
      >◐</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.addAdjustmentLayer()}
        disabled={!editor.hasImage}
        title={i18n.t('layer.addAdjustment')}
        aria-label={i18n.t('layer.addAdjustment')}
      >☀</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={(e) => { mergeDown(); void focusAfterDisabled(e); }}
        disabled={!editor.canMergeDown}
        title={i18n.t(editor.mergeDownUnsafe ? 'layer.mergeUnsafe' : 'layer.mergeDown')}
        aria-label={i18n.t('layer.mergeDown')}
        aria-describedby={editor.mergeDownUnsafe ? 'merge-down-unsafe' : undefined}
      >⬇</button>
      {#if editor.mergeDownUnsafe}
        <span id="merge-down-unsafe" class="sr-only">{i18n.t('layer.mergeUnsafe')}</span>
      {/if}
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={(e) => { editor.flattenAll(); void focusAfterDisabled(e); }}
        disabled={editor.layers.length <= 1}
        title={i18n.t('layer.flatten')}
        aria-label={i18n.t('layer.flatten')}
      >⬢</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={(e) => {
          if (!editor.activeLayerId) return;
          editor.deleteLayer(editor.activeLayerId);
          void focusAfterDisabled(e);
        }}
        disabled={!editor.activeLayer}
        title={i18n.t('layer.delete')}
        aria-label={i18n.t('layer.delete')}
      >🗑</button>
    </div>
  </div>

  <p id="layer-keyboard-hint" class="sr-only">{i18n.t('layer.keyboardHint')}</p>
  <div bind:this={layerList} class="px-2 pb-2 space-y-1 max-h-48 overflow-y-auto">
    {#each [...editor.layers].reverse() as layer, i (layer.id)}
      {@const realIndex = editor.layers.length - 1 - i}
      <div class="flex items-center gap-2 px-2 py-1.5 rounded transition-colors {editor.activeLayerId === layer.id ? 'bg-accent/20 ring-1 ring-accent' : 'hover:bg-surface-lighter'}">
        <button
          class="text-sm w-4 text-center"
          onclick={() => editor.toggleLayerVisibility(layer.id)}
          title={i18n.t('layer.toggleVisibility')}
          aria-label="{i18n.t('layer.toggleVisibility')} {layer.name}" aria-pressed={layer.visible}
        >
          {layer.visible ? '👁' : '⊘'}
        </button>

        <button
          class="flex flex-1 min-w-0 items-center gap-2 rounded text-start"
          class:hidden={editingId === layer.id}
          hidden={editingId === layer.id}
          draggable="true"
          aria-pressed={editor.activeLayerId === layer.id}
          aria-describedby="layer-keyboard-hint"
          aria-keyshortcuts="F2 Alt+ArrowUp Alt+ArrowDown"
          ondragstart={(e) => handleDragStart(e, realIndex)}
          ondragover={handleDragOver}
          ondrop={(e) => handleDrop(e, realIndex)}
          onclick={() => editor.setActiveLayer(layer.id)}
          ondblclick={() => startEdit(layer)}
          onkeydown={(e) => onLayerKeydown(e, layer, realIndex)}
        >
          {#if layer.thumbnail && !layer.isAdjustment}
            <img src={layer.thumbnail} alt="" class="w-8 h-8 shrink-0 rounded object-cover bg-surface-dark" />
          {:else if layer.isAdjustment}
            <span aria-hidden="true" class="w-8 h-8 shrink-0 rounded bg-surface-dark flex items-center justify-center text-sm">☀</span>
          {:else}
            <span class="w-8 h-8 shrink-0 rounded bg-surface-dark"></span>
          {/if}
          <bdi class="text-xs truncate">{layer.name}</bdi>
          {#if layer.clipped}
            <span class="text-xs text-accent shrink-0">{i18n.t('layer.clipped')}</span>
          {/if}
        </button>

        {#if editingId === layer.id}
          <input
            bind:value={editName}
            dir="auto"
            maxlength={LIMITS.maxLayerNameLength}
            aria-label={i18n.t('layer.rename')}
            use:focusName
            class="flex-1 min-w-0 h-8 bg-surface-dark text-xs px-1 py-0.5 rounded outline-none"
            onblur={commitEdit}
            onkeydown={async (e) => {
              e.stopPropagation();
              if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
              e.preventDefault();
              const row = e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[draggable=true]');
              if (e.key === 'Enter') commitEdit();
              else editingId = null;
              await tick();
              if (!editingId && row?.isConnected) row.focus({ preventScroll: true });
            }}
          />
        {/if}
      </div>
    {/each}

    {#if editor.layers.length === 0}
      <p class="text-xs text-gray-600 text-center py-4">{i18n.t('layer.empty')}</p>
    {/if}
  </div>

  {#if editor.activeLayer}
    <div class="px-3 py-2 border-t border-surface-lighter space-y-2">
      {#if editor.activeLayer.mask}
        <div class="flex items-center gap-2">
          <button
            bind:this={maskToggleButton}
            class="px-2 py-0.5 rounded text-xs {editor.activeLayer.maskEnabled ? 'text-accent' : 'text-gray-500'} hover:bg-surface-lighter"
            onclick={() => editor.toggleLayerMask()}
            title={i18n.t('layer.maskToggle')}
            aria-label={i18n.t('layer.maskToggle')}
            aria-pressed={editor.activeLayer.maskEnabled}
          >{editor.activeLayer.maskEnabled ? '◐' : '◯'}</button>
          <span class="text-xs text-gray-500">{i18n.t(editor.activeLayer.maskEnabled ? 'layer.maskEnabled' : 'layer.maskDisabled')}</span>
          <button
            class="ml-auto px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400"
            onclick={removeMask}
            title={i18n.t('layer.maskRemove')}
            aria-label={i18n.t('layer.maskRemove')}
          >✕</button>
        </div>
        {#if !editor.activeLayer.isAdjustment}
          <button
            bind:this={maskPaintButton}
            class="px-2 py-1 rounded text-xs disabled:opacity-40 {editor.isPaintingMask ? 'bg-accent text-surface-dark' : 'bg-surface-dark hover:bg-surface-lighter'}"
            aria-pressed={editor.isPaintingMask}
            disabled={!editor.activeLayer.maskEnabled}
            onclick={() => editor.setMaskPainting(!editor.isPaintingMask)}
          >{i18n.t('layer.maskPaint')}</button>
          {#if editor.isPaintingMask}
            <div class="flex flex-wrap gap-1" role="group" aria-label={i18n.t('layer.maskPaintEffect')}>
              {#each (['hide', 'reveal'] as const) as effect}
                <button
                  class="px-2 py-1 rounded text-xs {editor.maskPaintEffect === effect ? 'bg-accent text-surface-dark' : 'bg-surface-dark hover:bg-surface-lighter'}"
                  aria-pressed={editor.maskPaintEffect === effect}
                  onclick={() => (editor.maskPaintEffect = effect)}
                >{i18n.t(effect === 'hide' ? 'layer.maskHide' : 'layer.maskReveal')}</button>
              {/each}
            </div>
          {/if}
        {/if}
      {/if}
      {#if !editor.activeLayer.isAdjustment}
        <button
          class="px-2 py-1 rounded text-xs disabled:opacity-40 {editor.activeLayer.clipped ? 'bg-accent text-surface-dark' : 'bg-surface-dark hover:bg-surface-lighter'}"
          aria-pressed={!!editor.activeLayer.clipped}
          disabled={!editor.canToggleClipping}
          onclick={() => editor.toggleLayerClipping()}
        >{i18n.t('layer.clipToBelow')}</button>
      {/if}
      <div>
        <label for="layer-opacity" class="text-xs text-gray-500">{i18n.t('layer.opacity')} <span aria-hidden="true">{Math.round(editor.activeLayer.opacity * 100)}%</span></label>
        <input
          id="layer-opacity"
          type="range"
          min="0"
          max="100"
          value={editor.activeLayer.opacity * 100}
          class="w-full"
          onpointerdown={beginOpacityPreview}
          oninput={onOpacityInput}
          onchange={commitOpacity}
          onpointerup={commitOpacity}
          onpointercancel={commitOpacity}
          onblur={commitOpacity}
        />
      </div>
      <div>
        <label for="layer-blend" class="text-xs text-gray-500">{i18n.t('layer.blendMode')}</label>
        <select
          id="layer-blend"
          class="w-full bg-surface-dark text-xs px-2 py-1 rounded mt-1 outline-none"
          value={editor.activeLayer.blendMode}
          onchange={onBlendChange}
        >
          {#each BLEND_MODES as mode}
            <option value={mode}>{i18n.t(`blend.${mode}`)}</option>
          {/each}
        </select>
      </div>
    </div>
  {/if}
</div>
