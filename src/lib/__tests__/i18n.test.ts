import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import LanguageSwitcher from '../components/LanguageSwitcher.svelte';
import NewCanvasDialog from '../components/NewCanvasDialog.svelte';
import { i18n, LOCALES } from '../utils/i18n.svelte';

describe('i18n', () => {
  beforeEach(() => {
    i18n.setLocale('en');
  });

  afterEach(() => {
    i18n.setLocale('en');
  });

  it('defaults to English', () => {
    expect(i18n.locale).toBe('en');
  });

  it('translates keys in English', () => {
    expect(i18n.t('tool.move')).toBe('Move');
    expect(i18n.t('tool.brush')).toBe('Brush');
    expect(i18n.t('action.undo')).toBe('Undo');
  });

  it('falls back to key when translation missing', () => {
    expect(i18n.t('nonexistent.key')).toBe('nonexistent.key');
  });

  it('interpolates params', () => {
    expect(i18n.t('batch.results', { success: 2, total: 3 })).toBe('Results (2/3)');
    expect(i18n.t('toast.fileLoadFailed', { name: '$&-{detail}.png', detail: 'Too large' }))
      .toBe('Could not load $&-{detail}.png: Too large');
  });

  it('switches to Spanish', () => {
    i18n.setLocale('es');
    expect(i18n.t('tool.move')).toBe('Mover');
    expect(i18n.t('action.undo')).toBe('Deshacer');
  });

  it('switches to French', () => {
    i18n.setLocale('fr');
    expect(i18n.t('tool.move')).toBe('Déplacer');
    expect(i18n.t('action.undo')).toBe('Annuler');
  });

  it('switches to Portuguese', () => {
    i18n.setLocale('pt');
    expect(i18n.t('tool.move')).toBe('Mover');
    expect(i18n.t('action.undo')).toBe('Desfazer');
  });

  it('switches to Arabic', () => {
    i18n.setLocale('ar');
    expect(i18n.t('tool.move')).toBe('تحريك');
    expect(i18n.isRTL).toBe(true);
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.title).toBe('900Image — محرر صور يعمل في المتصفح');
    i18n.setLocale('es');
    expect(document.documentElement.lang).toBe('es');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('switches to Hindi', () => {
    i18n.setLocale('hi');
    expect(i18n.t('tool.move')).toBe('खिसकाएँ');
    expect(i18n.isRTL).toBe(false);
  });

  it('switches to Swahili', () => {
    i18n.setLocale('sw');
    expect(i18n.t('tool.move')).toBe('Sogeza');
    expect(i18n.t('action.undo')).toBe('Rudisha');
  });

  it('keeps the dictionary keys and interpolation placeholders in sync', () => {
    const english = i18n.dict;
    const keys = Object.keys(english).sort();
    const placeholders = (value: string) => value.match(/\{\w+\}/g)?.sort() ?? [];
    for (const { code } of LOCALES) {
      i18n.setLocale(code);
      expect(Object.keys(i18n.dict).sort(), code).toEqual(keys);
      for (const key of keys) {
        expect(i18n.dict[key].trim(), `${code}: ${key}`).not.toBe('');
        expect(placeholders(i18n.dict[key]), `${code}: ${key}`).toEqual(placeholders(english[key]));
      }
    }
  });

  it('updates an open dialog after switching languages', async () => {
    render(LanguageSwitcher);
    render(NewCanvasDialog);
    expect(screen.getByRole('dialog', { name: 'New Canvas' })).toBeInTheDocument();

    await fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
      target: { value: 'fr' },
    });

    expect(screen.getByRole('dialog', { name: i18n.t('dialog.newCanvas') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Carré' })).toBeInTheDocument();
  });

  it('has 7 locales configured', () => {
    expect(LOCALES).toHaveLength(7);
  });

  it('only Arabic is RTL', () => {
    const rtl = LOCALES.filter((l) => l.rtl);
    expect(rtl).toHaveLength(1);
    expect(rtl[0].code).toBe('ar');
  });
});
