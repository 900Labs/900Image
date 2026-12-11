import { en } from '../locales/en';
import { es } from '../locales/es';
import { fr } from '../locales/fr';
import { pt } from '../locales/pt';
import { ar } from '../locales/ar';
import { hi } from '../locales/hi';
import { sw } from '../locales/sw';
import { setDiagnosticLocale } from './diagnostics';

export type LocaleCode = 'en' | 'es' | 'fr' | 'pt' | 'ar' | 'hi' | 'sw';

export const LOCALES: { code: LocaleCode; name: string; rtl: boolean }[] = [
  { code: 'en', name: 'English', rtl: false },
  { code: 'es', name: 'Español', rtl: false },
  { code: 'fr', name: 'Français', rtl: false },
  { code: 'pt', name: 'Português', rtl: false },
  { code: 'ar', name: 'العربية', rtl: true },
  { code: 'hi', name: 'हिन्दी', rtl: false },
  { code: 'sw', name: 'Kiswahili', rtl: false },
];

type Dict = Record<string, string>;

const DICTS: Record<LocaleCode, Dict> = { en, es, fr, pt, ar, hi, sw };

class I18nStore {
  locale = $state<LocaleCode>('en');

  get dict(): Dict {
    return DICTS[this.locale] ?? en;
  }

  get isRTL(): boolean {
    return LOCALES.find((l) => l.code === this.locale)?.rtl ?? false;
  }

  setLocale(code: LocaleCode): void {
    this.locale = code;
    setDiagnosticLocale(code);
    if (typeof document !== 'undefined') {
      document.documentElement.dir = this.isRTL ? 'rtl' : 'ltr';
      document.documentElement.lang = code;
      document.title = this.t('app.documentTitle');
    }
  }

  t(key: string, params?: Record<string, string | number>): string {
    const template = this.dict[key] ?? en[key] ?? key;
    return params
      ? template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : placeholder)
      : template;
  }
}

export const i18n = new I18nStore();
