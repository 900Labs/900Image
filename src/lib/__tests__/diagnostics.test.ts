import { afterEach, describe, expect, it } from 'vitest';
import { diagnosticMessages, fallbackDiagnostic } from '../utils/diagnostics-catalog';
import { i18n, type LocaleCode } from '../utils/i18n.svelte';
import { getErrorMessage, ResourceLimitError, UserFacingError, validateCanvasSize, validateImageFile } from '../utils/limits';
import { validateProjectFile } from '../utils/project';

const locales = ['en', 'es', 'fr', 'pt', 'ar', 'hi', 'sw'] as const satisfies readonly LocaleCode[];
const imageTypeMessages = [
  'Unsupported image file type.',
  'El tipo de archivo de imagen no es compatible.',
  'Type de fichier image non pris en charge.',
  'Tipo de arquivo de imagem incompatível.',
  'نوع ملف الصورة غير مدعوم.',
  'यह चित्र फ़ाइल प्रकार समर्थित नहीं है।',
  'Aina hii ya faili ya picha haitumiki.',
];

function catchError(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the validator to throw');
}

afterEach(() => i18n.setLocale('en'));

describe('utility error localization', () => {
  it.each(locales)('uses the selected %s locale for app validation and leaves errors unchanged', (locale) => {
    const file = new File([], 'image.tiff', { type: 'image/tiff' });
    const error = catchError(() => validateImageFile(file));
    expect(error).toBeInstanceOf(UserFacingError);
    expect(error).toHaveProperty('message', imageTypeMessages[0]);

    i18n.setLocale(locale);
    expect(getErrorMessage(error)).toBe(imageTypeMessages[locales.indexOf(locale)]);
    expect(error).toHaveProperty('message', imageTypeMessages[0]);
  });

  it('localizes a limit with its layer name and leaves interpolation-like text literal', () => {
    const name = 'sample "draft" $& {count}';
    const error = catchError(() => validateCanvasSize(8193, 10, `Layer "${name}"`));
    expect(getErrorMessage(error)).toBe(`Layer "${name}" is too large. Maximum dimension is 8192px.`);

    i18n.setLocale('fr');
    const max = new Intl.NumberFormat('fr').format(8192);
    expect(getErrorMessage(error)).toBe(`Calque "${name}" : la dimension est trop grande. Maximum : ${max} px.`);

    i18n.setLocale('en');
    expect(getErrorMessage(error)).toBe(`Layer "${name}" is too large. Maximum dimension is 8192px.`);
  });

  it('localizes numbered project fields and its expected version', () => {
    i18n.setLocale('es');
    const versionError = catchError(() => validateProjectFile({ version: 5 }));
    expect(getErrorMessage(versionError)).toBe('La versión del proyecto no es compatible. Se esperaba la versión 1, 2 o 3.');
    expect(getErrorMessage(new UserFacingError('Layer "Warm" adjustment version is invalid.')))
      .toBe('Capa "Warm" · ajuste · versión: valor no válido.');
    expect(getErrorMessage(new UserFacingError('Layer "Warm" clipping is invalid.')))
      .toBe('Capa "Warm" · recorte: valor no válido.');

    const nameError = catchError(() => validateProjectFile({
      version: 1,
      canvasWidth: 2,
      canvasHeight: 2,
      layers: [{ id: 'foreground', name: null }],
    }));
    expect(getErrorMessage(nameError)).toBe('Capa 1 · nombre: valor no válido.');
  });

  it('localizes resource limits without changing their exception class', () => {
    i18n.setLocale('pt');
    const error = new ResourceLimitError('PSD layer "frente" needs too much decoded image memory. Maximum is 256.0 MB.');
    expect(getErrorMessage(error)).toBe('Camada do PSD "frente": as imagens decodificadas exigem memória demais. Máximo: 256.0 MB.');
    expect(error).toBeInstanceOf(UserFacingError);
    expect(error.name).toBe('ResourceLimitError');
  });

  it('uses a localized fallback for unrecognized app validation and preserves native error details', () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    const originalAbortDetail = getErrorMessage(abort);
    i18n.setLocale('sw');
    expect(getErrorMessage(new UserFacingError('A future editor validation failed.'))).toBe('Operesheni haikuweza kukamilika.');
    expect(getErrorMessage(undefined)).toBe('Hitilafu isiyotarajiwa');
    expect(getErrorMessage(new Error('Unable to load image file.'))).toBe('Imeshindikana kupakia faili ya picha.');
    expect(getErrorMessage(new TypeError('Unable to load image file.'))).toBe('Unable to load image file.');
    expect(getErrorMessage(new TypeError('Canvas width must be a positive whole number.'))).toBe('Canvas width must be a positive whole number.');
    expect(getErrorMessage(abort)).toBe(originalAbortDetail);
    expect(originalAbortDetail).toContain(abort.message);
  });

  it.each(locales.slice(1))('preserves every diagnostic template parameter when rendering in %s', (locale) => {
    i18n.setLocale(locale);
    const column = locales.indexOf(locale);
    const values: Record<string, string> = { label: 'Sentinel', count: '987', maximum: '987.0 MB', size: '123.0 MB' };
    for (const row of diagnosticMessages) {
      const placeholders = (text: string) => Array.from(text.matchAll(/\{(\w+)\}/g), (match) => match[1]).sort();
      expect(placeholders(row[column]), row[0]).toEqual(placeholders(row[0]));

      const message = row[0].replace(/\{(\w+)\}/g, (_, key: string) => values[key]);
      const localized = getErrorMessage(new UserFacingError(message));
      expect(localized, row[0]).not.toBe(fallbackDiagnostic[column]);
      for (const key of placeholders(row[0])) {
        const value = key === 'count' ? new Intl.NumberFormat(locale).format(Number(values[key])) : values[key];
        expect(localized, row[0]).toContain(value);
      }
    }
  });
});
