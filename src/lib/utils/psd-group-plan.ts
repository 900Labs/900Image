import type { Layer as PsdLayer, Psd } from 'ag-psd';
import type { PsdAdjustmentPlan } from './psd-brightness';
import { hasDefaultBlendRanges } from './psd-effects';
import type { PsdGroupStep } from './psd-group-composite';
import type { ImportablePsdLayer, PsdRasterMask } from './psd-import';
import { LIMITS } from './limits';

type GroupStep = Extract<PsdGroupStep, { kind: 'group' }>;
type AdjustmentStep = Extract<PsdGroupStep, { kind: 'adjust' }>;

export interface PsdGroupPlan {
  first: number;
  name: string;
  mode: 'normal' | 'screen';
  steps: PsdGroupStep[];
  groupMasks: Map<PsdRasterMask, GroupStep>;
  adjustmentMasks: Map<PsdRasterMask, AdjustmentStep>;
  work: number;
  temporary: number;
  maskBytes: number;
}

interface Adjustment {
  plan: PsdAdjustmentPlan;
  mask?: PsdRasterMask;
}

// Only an isolated group with no paint can be discarded this way. An
// adjustment-only Pass Through group can still modify its local backdrop.
function hasVisiblePaint(nodes: PsdLayer[]): boolean {
  return nodes.some(node => !node.hidden && (node.children ? hasVisiblePaint(node.children) : !node.adjustment));
}

function simple(source: PsdLayer) {
  return !source.clipping && !source.knockout && !source.blendInteriorElements &&
    (!source.effects || source.effects.disabled) && (!source.vectorMask || source.vectorMask.disable) &&
    hasDefaultBlendRanges(source.blendingRanges);
}

function activeMask(source: PsdLayer) {
  return (source.mask && !source.mask.disabled) || (source.realMask && !source.realMask.disabled);
}

// The importer already reserved all original leaves. A visible group copy
// is optional and must represent the entire visible subtree or none of it.
export function planPsdGroup(
  psd: Psd, root: PsdLayer, first: number, members: ImportablePsdLayer[],
  adjustment: (source: PsdLayer) => Adjustment | undefined, neutral: (source: PsdLayer) => boolean,
): PsdGroupPlan | undefined {
  const mode = root.blendMode;
  if (!root.children || (mode !== 'normal' && mode !== 'screen') || !simple(root) || members.length < 2) return;
  const indices = new Map(members.map((member, index) => [member.source, index]));
  const inherited = new Map(members.flatMap(item => item.inheritedMasks.map(mask => [mask.owner, mask] as const)));
  const groupMasks = new Map<PsdRasterMask, GroupStep>();
  const adjustmentMasks = new Map<PsdRasterMask, AdjustmentStep>();
  const pixels = psd.width * psd.height;
  let maxDepth = 0;
  let paint = 0;
  let changes = 0;
  let work = pixels * 2;
  let maskBytes = 0;
  let decoded = 0;

  function visit(nodes: PsdLayer[], depth: number, masked: boolean): PsdGroupStep[] | undefined {
    maxDepth = Math.max(depth, maxDepth);
    const steps: PsdGroupStep[] = [];
    for (const source of nodes) {
      if (source.hidden || source.opacity === 0) continue;
      if (!simple(source) || (source.fillOpacity ?? 1) !== 1) return;
      const mode = source.blendMode ?? 'normal';
      if (source.children) {
        if (mode !== 'pass through' && !hasVisiblePaint(source.children)) continue;
        if ((mode !== 'normal' && mode !== 'screen' && mode !== 'pass through') || (source.opacity ?? 1) !== 1) return;
        const mask = inherited.get(source);
        if (activeMask(source) && (!mask || source.realMask || mask.source.userMaskFeather ||
            (mask.source.userMaskDensity ?? 1) !== 1)) return;
        const children = visit(source.children, depth + 1, masked || !!mask);
        if (!children) return;
        const group: GroupStep = { kind: 'group', mode, steps: children };
        if (mask) {
          maskBytes += mask.width * mask.height * 4;
          groupMasks.set(mask, group);
        }
        work += pixels * 2;
        steps.push(group);
      } else if (source.adjustment) {
        if (mode !== 'normal' || (source.opacity ?? 1) !== 1 || (source.right ?? 0) !== (source.left ?? 0) ||
            (source.bottom ?? 0) !== (source.top ?? 0)) return;
        if (neutral(source)) continue;
        if (++changes > LIMITS.maxLayers) return;
        const transfer = adjustment(source);
        if (!transfer) return;
        const step: AdjustmentStep = { kind: 'adjust', plan: transfer.plan };
        const mask = transfer.mask;
        if (mask && !mask.source.disabled) {
          const samples = mask.width * mask.height;
          decoded += samples * 4;
          work += pixels + samples;
          adjustmentMasks.set(mask, step);
        }
        work += pixels * transfer.plan.passes;
        steps.push(step);
      } else {
        const index = indices.get(source);
        if (index === undefined) {
          // A truly empty raster record contributes no pixels.
          if ((source.right ?? 0) === (source.left ?? 0) && (source.bottom ?? 0) === (source.top ?? 0) &&
              !source.vectorFill && !source.text && !source.placedLayer) continue;
          return;
        }
        const item = members[index];
        if (!item.visible || item.clipped || item.vector || item.adjustments ||
            (mode !== 'normal' && mode !== 'darken')) return;
        // A combined leaf mask has already absorbed the ancestor mask.
        // Never feed that projection back into the group a second time.
        const own = !!activeMask(source);
        if (own && (masked || !item.mask || item.mask.source.disabled || item.mask.source.userMaskFeather ||
            (item.mask.source.userMaskDensity ?? 1) !== 1)) return;
        paint++;
        work += Math.min(pixels, item.width * item.height) * (own ? 2 : 1);
        steps.push({ kind: 'paint', index: first + index, masked: own });
      }
    }
    return steps;
  }

  const steps = visit(root.children, 0, false);
  if (!steps || !changes || !maxDepth || paint < 2 || work > LIMITS.maxAdjustmentWorkPixels) return;
  // One premultiplied Float32 strip per scope plus paint and mask readback.
  const temporary = decoded + Math.min(pixels, 65_536) * (16 * (1 + maxDepth) + 8) + 4;
  return { first, name: root.name || 'Layer', mode, steps, groupMasks, adjustmentMasks, work, temporary, maskBytes };
}
