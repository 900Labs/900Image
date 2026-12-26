import { BitmapRecovery, projectPngMode, type BitmapProject, type ProjectFile } from './project';
import { runRecoveryWorker } from './recovery-worker';
import { loadAutosave, type AutosaveEntry } from './storage';

export async function loadRecovery(entry: AutosaveEntry): Promise<ProjectFile | BitmapRecovery | null> {
  const { key, savedAt } = entry;
  if (entry.canvasWidth * entry.canvasHeight >= 8_000_000 &&
      typeof Worker === 'function' && typeof createImageBitmap === 'function' && typeof ImageBitmap === 'function' &&
      await projectPngMode() === 'native') {
    const result = await runRecoveryWorker<BitmapProject | 'fallback' | null>(() =>
      new Worker(new URL('./recovery-image.worker.ts', import.meta.url), { type: 'module' }), { key, savedAt });
    if (result === null) return null;
    if (result && result !== 'fallback') {
      const recovery = new BitmapRecovery(result);
      if (result.savedAt === savedAt) return recovery;
      recovery.close();
      return null;
    }
  }
  return loadAutosave(key, savedAt);
}
