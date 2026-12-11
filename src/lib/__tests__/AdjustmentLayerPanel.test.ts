import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { expect, it } from 'vitest';
import AdjustmentLayerPanel from '../components/AdjustmentLayerPanel.svelte';
import { editor } from '../stores/editor.svelte';

it('offers the update on the selected legacy adjustment layer and shows it again after Undo', async () => {
  editor.newCanvas(20, 12);
  editor.addAdjustmentLayer();
  const legacyLayer = editor.activeLayer!;
  legacyLayer.adjustmentVersion = 1;
  editor.addAdjustmentLayer();
  const otherLegacyLayer = editor.activeLayer!;
  otherLegacyLayer.adjustmentVersion = 1;
  editor.addAdjustmentLayer();

  render(AdjustmentLayerPanel);
  expect(screen.queryByRole('button', { name: 'Update controls' })).toBeNull();

  editor.setActiveLayer(legacyLayer.id);
  const update = await screen.findByRole('button', { name: 'Update controls' });
  expect(screen.getByText('This layer uses the original behavior for Highlights, Shadows and Vibrance to preserve the image’s appearance.')).toBeVisible();
  expect(update).toHaveAccessibleDescription('Updating may change the image’s appearance. Use Undo to go back.');

  await fireEvent.click(update);
  expect(editor.activeLayer?.adjustmentVersion).toBe(2);
  expect(otherLegacyLayer.adjustmentVersion).toBe(1);
  expect(screen.queryByRole('button', { name: 'Update controls' })).toBeNull();
  expect(screen.getByRole('button', { name: /Advanced/ })).toHaveFocus();

  editor.undo();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Update controls' })).toBeVisible());
  expect(editor.activeLayer).toMatchObject({ id: legacyLayer.id, adjustmentVersion: 1 });
});
