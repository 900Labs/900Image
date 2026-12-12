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
const LOCALE_STORAGE_KEY = '900image.locale';

function isLocaleCode(value: string | null): value is LocaleCode {
  return LOCALES.some(({ code }) => code === value);
}

function readLocale(): LocaleCode {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (isLocaleCode(saved)) return saved;
    } catch {
      // The editor can still use the default locale when storage is unavailable.
    }
  }
  return 'en';
}

class I18nStore {
  locale = $state<LocaleCode>(readLocale());

  constructor() {
    this.updateDocument();
  }

  get dict(): Dict {
    return DICTS[this.locale] ?? en;
  }

  get isRTL(): boolean {
    return LOCALES.find((l) => l.code === this.locale)?.rtl ?? false;
  }

  setLocale(code: LocaleCode): void {
    if (!isLocaleCode(code)) return;
    this.locale = code;
    this.updateDocument();
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, code);
      } catch {
        // A storage failure only prevents persistence across page loads.
      }
    }
  }

  private updateDocument(): void {
    setDiagnosticLocale(this.locale);
    if (typeof document !== 'undefined') {
      document.documentElement.dir = this.isRTL ? 'rtl' : 'ltr';
      document.documentElement.lang = this.locale;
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
