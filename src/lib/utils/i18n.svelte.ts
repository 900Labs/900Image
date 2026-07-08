import { en } from '../locales/en';
import { es } from '../locales/es';
import { fr } from '../locales/fr';
import { pt } from '../locales/pt';
import { ar } from '../locales/ar';
import { hi } from '../locales/hi';
import { sw } from '../locales/sw';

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
    if (typeof document !== 'undefined') {
      document.documentElement.dir = this.isRTL ? 'rtl' : 'ltr';
      document.documentElement.lang = code;
    }
  }

  t(key: string, params?: Record<string, string | number>): string {
    let str = this.dict[key] ?? en[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        str = str.replace(`{${k}}`, String(v));
      }
    }
    return str;
  }
}

export const i18n = new I18nStore();
