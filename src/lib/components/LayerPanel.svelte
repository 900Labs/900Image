<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { BLEND_MODES, BLEND_MODE_LABELS } from '../types';
  import type { Layer } from '../types';

  let editingId: string | null = $state(null);
  let editName = $state('');
  let opacityPreviewStart: { id: string; opacity: number } | null = null;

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
  <div class="px-3 py-2 flex items-center justify-between">
    <span class="text-xs font-semibold uppercase tracking-wide text-gray-500">Layers</span>
    <div class="flex gap-1">
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.addBlankLayer()}
        disabled={!editor.hasImage}
        title="Add blank layer"
        aria-label="Add blank layer"
      >+</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.duplicateActiveLayer()}
        disabled={!editor.activeLayer}
        title="Duplicate layer"
        aria-label="Duplicate layer"
      >⎘</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.addLayerMask()}
        disabled={!editor.activeLayer || (editor.activeLayer.mask !== null)}
        title="Add layer mask"
        aria-label="Add layer mask"
      >◐</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.addAdjustmentLayer()}
        disabled={!editor.hasImage}
        title="Add adjustment layer"
        aria-label="Add adjustment layer"
      >☀</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.mergeDown()}
        disabled={!editor.activeLayerId || editor.layers.findIndex((l) => l.id === editor.activeLayerId) <= 0}
        title="Merge down"
        aria-label="Merge down"
      >⬇</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.flattenAll()}
        disabled={editor.layers.length <= 1}
        title="Flatten all"
        aria-label="Flatten all layers"
      >⬢</button>
      <button
        class="px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400 disabled:opacity-30"
        onclick={() => editor.activeLayerId && editor.deleteLayer(editor.activeLayerId)}
        disabled={!editor.activeLayer}
        title="Delete layer"
        aria-label="Delete layer"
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
        onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); editor.setActiveLayer(layer.id); } }}
      >
        <button
          class="text-sm w-4 text-center"
          onclick={(e) => { e.stopPropagation(); editor.toggleLayerVisibility(layer.id); }}
          title="Toggle visibility"
          aria-label="Toggle layer visibility for {layer.name}"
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
              class="w-full bg-surface-dark text-xs px-1 py-0.5 rounded outline-none"
              onblur={commitEdit}
              onkeydown={(e) => { if (e.key === 'Enter') commitEdit(); }}
            />
          {:else}
            <p class="text-xs truncate" ondblclick={() => startEdit(layer)}>{layer.name}</p>
          {/if}
        </div>
      </div>
    {/each}

    {#if editor.layers.length === 0}
      <p class="text-xs text-gray-600 text-center py-4">No layers yet</p>
    {/if}
  </div>

  {#if editor.activeLayer}
    <div class="px-3 py-2 border-t border-surface-lighter space-y-2">
      {#if editor.activeLayer.mask}
        <div class="flex items-center gap-2">
          <button
            class="px-2 py-0.5 rounded text-xs {editor.activeLayer.maskEnabled ? 'text-accent' : 'text-gray-500'} hover:bg-surface-lighter"
            onclick={() => editor.toggleLayerMask()}
            title="Toggle mask"
            aria-label="Toggle layer mask"
          >{editor.activeLayer.maskEnabled ? '◐' : '◯'}</button>
          <span class="text-xs text-gray-500">Mask {editor.activeLayer.maskEnabled ? 'on' : 'off'}</span>
          <button
            class="ml-auto px-2 py-0.5 rounded text-xs hover:bg-surface-lighter text-gray-400"
            onclick={() => editor.removeLayerMask()}
            title="Remove mask"
            aria-label="Remove layer mask"
          >✕</button>
        </div>
      {/if}
      <div>
        <label for="layer-opacity" class="text-xs text-gray-500">Opacity: {Math.round(editor.activeLayer.opacity * 100)}%</label>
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
        <label for="layer-blend" class="text-xs text-gray-500">Blend Mode</label>
        <select
          id="layer-blend"
          class="w-full bg-surface-dark text-xs px-2 py-1 rounded mt-1 outline-none"
          value={editor.activeLayer.blendMode}
          onchange={onBlendChange}
        >
          {#each BLEND_MODES as mode}
            <option value={mode}>{BLEND_MODE_LABELS[mode]}</option>
          {/each}
        </select>
      </div>
    </div>
  {/if}
</div>
