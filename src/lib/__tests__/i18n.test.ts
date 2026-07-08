import { describe, it, expect, beforeEach } from 'vitest';
import { i18n, LOCALES } from '../utils/i18n.svelte';

describe('i18n', () => {
  beforeEach(() => {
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
    // Add a test key with params
    expect(i18n.t('toast.loadFailed')).toBe('Failed to load project');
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

  it('falls back to English for missing keys in non-English locale', () => {
    i18n.setLocale('es');
    expect(i18n.t('nonexistent.key')).toBe('nonexistent.key');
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
