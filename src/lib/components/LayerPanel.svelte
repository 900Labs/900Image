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
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.addLayerMask()}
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
        onclick={mergeDown}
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
        onclick={() => editor.flattenAll()}
        disabled={editor.layers.length <= 1}
        title={i18n.t('layer.flatten')}
        aria-label={i18n.t('layer.flatten')}
      >⬢</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.activeLayerId && editor.deleteLayer(editor.activeLayerId)}
        disabled={!editor.activeLayer}
        title={i18n.t('layer.delete')}
        aria-label={i18n.t('layer.delete')}
      >🗑</button>
    </div>
  </div>

  <div class="px-2 pb-2 space-y-1 max-h-48 overflow-y-auto">
    {#each [...editor.layers].reverse() as layer, i (layer.id)}
      {@const realIndex = editor.layers.length - 1 - i}
      <div
        class="flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer transition-colors {editor.activeLayerId === layer.id ? 'bg-accent/20 ring-1 ring-accent' : 'hover:bg-surface-lighter'}"
        draggable="true"
        role="button"
        tabindex="0"
        ondragstart={(e) => handleDragStart(e, realIndex)}
        ondragover={handleDragOver}
        ondrop={(e) => handleDrop(e, realIndex)}
        onclick={() => editor.setActiveLayer(layer.id)}
        onkeydown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'F2') { e.preventDefault(); startEdit(layer); }
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); editor.setActiveLayer(layer.id); }
        }}
      >
        <button
          class="text-sm w-4 text-center"
          onclick={(e) => { e.stopPropagation(); editor.toggleLayerVisibility(layer.id); }}
          title={i18n.t('layer.toggleVisibility')}
          aria-label="{i18n.t('layer.toggleVisibility')} {layer.name}" aria-pressed={layer.visible}
        >
          {layer.visible ? '👁' : '⊘'}
        </button>

        {#if layer.thumbnail && !layer.isAdjustment}
          <img src={layer.thumbnail} alt="" class="w-8 h-8 rounded object-cover bg-surface-dark" />
        {:else if layer.isAdjustment}
          <div class="w-8 h-8 rounded bg-surface-dark flex items-center justify-center text-sm">☀</div>
        {:else}
          <div class="w-8 h-8 rounded bg-surface-dark"></div>
        {/if}

        <div class="flex-1 min-w-0">
          {#if editingId === layer.id}
            <input
              bind:value={editName}
              maxlength={LIMITS.maxLayerNameLength}
              aria-label={i18n.t('layer.rename')}
              use:focusName
              class="w-full bg-surface-dark text-xs px-1 py-0.5 rounded outline-none"
              onblur={commitEdit}
              onkeydown={async (e) => {
                e.stopPropagation();
                if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
                e.preventDefault();
                const row = e.currentTarget.closest<HTMLElement>('[draggable=true]');
                if (e.key === 'Enter') commitEdit();
                else editingId = null;
                await tick();
                if (!editingId && row?.isConnected) row.focus({ preventScroll: true });
              }}
            />
          {:else}
            <p class="text-xs truncate" ondblclick={() => startEdit(layer)}>{layer.name}</p>
          {/if}
        </div>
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
            class="px-2 py-0.5 rounded text-xs {editor.activeLayer.maskEnabled ? 'text-accent' : 'text-gray-500'} hover:bg-surface-lighter"
            onclick={() => editor.toggleLayerMask()}
            title={i18n.t('layer.maskToggle')}
            aria-label={i18n.t('layer.maskToggle')}
            aria-pressed={editor.activeLayer.maskEnabled}
          >{editor.activeLayer.maskEnabled ? '◐' : '◯'}</button>
          <span class="text-xs text-gray-500">{i18n.t(editor.activeLayer.maskEnabled ? 'layer.maskEnabled' : 'layer.maskDisabled')}</span>
          <button
            class="ml-auto px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400"
            onclick={() => editor.removeLayerMask()}
            title={i18n.t('layer.maskRemove')}
            aria-label={i18n.t('layer.maskRemove')}
          >✕</button>
        </div>
        {#if !editor.activeLayer.isAdjustment}
          <button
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
      <div>
        <label for="layer-opacity" class="text-xs text-gray-500">{i18n.t('layer.opacity')} {Math.round(editor.activeLayer.opacity * 100)}%</label>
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
