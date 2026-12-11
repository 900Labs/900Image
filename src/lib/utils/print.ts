import { flattenToCanvas } from '../canvas/renderer';
import type { Layer } from '../types';
import { UserFacingError, validateCanvasSize } from './limits';

type PaperSize = 'a4' | 'a3' | 'letter' | 'legal' | 'a5';
type Orientation = 'portrait' | 'landscape';
type FitMode = 'contain' | 'cover' | 'actual';

const paperSizes: Record<PaperSize, { w: number; h: number }> = {
  a4: { w: 210, h: 297 },
  a3: { w: 297, h: 420 },
  letter: { w: 216, h: 279 },
  legal: { w: 216, h: 356 },
  a5: { w: 148, h: 210 },
};

function computeFit(imgW: number, imgH: number, availW: number, availH: number, fitMode: FitMode) {
  if (fitMode === 'actual') {
    const mmPerPx = 25.4 / 96;
    return { w: imgW * mmPerPx, h: imgH * mmPerPx };
  }
  if (fitMode === 'cover') {
    const scale = Math.max(availW / imgW, availH / imgH);
    return { w: imgW * scale, h: imgH * scale };
  }
  const scale = Math.min(availW / imgW, availH / imgH);
  return { w: imgW * scale, h: imgH * scale };
}

export function printImage(
  layers: Layer[],
  width: number,
  height: number,
  paperSize: PaperSize,
  orientation: Orientation,
  fitMode: FitMode,
  margin: number,
  title = 'Print - 900Image',
): void {
  validateCanvasSize(width, height, 'Print');
  const canvas = flattenToCanvas(layers, width, height);
  const dataUrl = canvas.toDataURL('image/png');

  const paper = paperSizes[paperSize];
  const isLandscape = orientation === 'landscape';
  const pw = isLandscape ? paper.h : paper.w;
  const ph = isLandscape ? paper.w : paper.h;
  const availW = pw - margin * 2;
  const availH = ph - margin * 2;
  const fit = computeFit(width, height, availW, availH, fitMode);

  const fitCss = fitMode === 'cover' ? 'object-fit: cover;' : fitMode === 'contain' ? 'object-fit: contain;' : '';
  const styleTag = '<st' + 'yle>' +
    '@page { size: ' + paperSize + ' ' + orientation + '; margin: ' + margin + 'mm; }' +
    '* { margin: 0; padding: 0; box-sizing: border-box; }' +
    'html, body { width: 100%; height: 100%; }' +
    'body { display: flex; align-items: center; justify-content: center; overflow: hidden; }' +
    'img { width: ' + fit.w + 'mm; height: ' + fit.h + 'mm; ' + fitCss + ' }' +
    '</st' + 'yle>';

  const html = '<!DOCTYPE html><html><head>' +
    styleTag +
    '</head><body>' +
    '<img src="' + dataUrl + '" onload="window.print();setTimeout(function(){window.close();},500);" />' +
    '</body></html>';

  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    throw new UserFacingError('The browser blocked the print window.');
  }
  printWindow.document.write(html);
  printWindow.document.title = title;
  printWindow.document.documentElement.lang = document.documentElement.lang;
  printWindow.document.documentElement.dir = document.documentElement.dir;
  printWindow.document.close();
}
