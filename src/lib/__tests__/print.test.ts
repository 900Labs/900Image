import { afterEach, describe, expect, it, vi } from 'vitest';
import { printImage } from '../utils/print';

afterEach(() => vi.restoreAllMocks());

describe('printing', () => {
  it('rejects invalid dimensions before opening the popup', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(() => printImage([], 0, 64, 'a4', 'portrait', 'contain', 10)).toThrow();
    expect(open).not.toHaveBeenCalled();
  });

  it('explains a blocked popup', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    expect(() => printImage([], 96, 48, 'a4', 'portrait', 'contain', 10)).toThrow(/blocked the print window/);
  });

  it.each([
    ['portrait', 'contain', 190, 95],
    ['landscape', 'cover', 380, 190],
    ['portrait', 'actual', 25.4, 12.7],
  ] as const)('prints once after image load for %s / %s', (orientation, mode, w, h) => {
    const doc = document.implementation.createHTMLDocument();
    const popup = { document: doc, print: vi.fn(), close: vi.fn(), setTimeout: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const title = 'Draft <b>1</b>';
    printImage([], 96, 48, 'a4', orientation, mode, 10, title);
    expect(doc.title).toBe(title);
    expect(doc.querySelector('b')).toBeNull();
    const css = doc.querySelector('style')!.textContent;
    expect(css).toContain(`size: a4 ${orientation}; margin: 10mm;`);
    expect(css).toContain(`width: ${w}mm; height: ${h}mm;`);
    const image = doc.images[0];
    expect(image.alt).toBe(title);
    expect(image.hasAttribute('onload')).toBe(false);
    expect(popup.print).not.toHaveBeenCalled();
    image.dispatchEvent(new Event('load'));
    image.dispatchEvent(new Event('load'));
    expect(popup.print).toHaveBeenCalledTimes(1);
    expect(popup.setTimeout).toHaveBeenCalledOnce();
    popup.setTimeout.mock.calls[0][0]();
    expect(popup.close).toHaveBeenCalledOnce();
  });
});
