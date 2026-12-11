import type { LocaleCode } from './i18n.svelte';
import { diagnosticLabels, diagnosticMessages, fallbackDiagnostic, type DiagnosticRow } from './diagnostics-catalog';

type TranslationColumn = 1 | 2 | 3 | 4 | 5 | 6;

const columns: Record<Exclude<LocaleCode, 'en'>, TranslationColumn> = { es: 1, fr: 2, pt: 3, ar: 4, hi: 5, sw: 6 };
const exactMessages = new Map<string, DiagnosticRow>();
const labels = new Map(diagnosticLabels.map((row) => [row[0], row]));
const messagePatterns: { pattern: RegExp; translations: DiagnosticRow }[] = [];

let locale: LocaleCode = 'en';

// Match only the app's display templates. Error.message stays unchanged for callers and tests.
for (const row of diagnosticMessages) {
  const source = row[0];
  if (!source.includes('{')) {
    exactMessages.set(source, row);
    continue;
  }
  const parts = source.split(/(\{\w+\})/).map((part) => {
    const parameter = /^\{(\w+)\}$/.exec(part)?.[1];
    if (!parameter) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const value = parameter === 'count' ? '\\d+' : '.+';
    return `(?<${parameter}>${value})`;
  });
  messagePatterns.push({ pattern: new RegExp(`^${parts.join('')}$`, 's'), translations: row });
}

export function setDiagnosticLocale(code: LocaleCode): void {
  locale = code;
}

export function localizeDiagnostic(message: string, displayLocale = locale): string {
  if (displayLocale === 'en') return message;
  const column = columns[displayLocale];
  const exact = exactMessages.get(message);
  if (exact) return exact[column];

  for (const { pattern, translations } of messagePatterns) {
    const values = pattern.exec(message)?.groups;
    if (!values) continue;
    return translations[column].replace(/\{(\w+)\}/g, (_, key: string) => {
      if (key === 'label') return localizeLabel(values[key], column, displayLocale);
      if (key === 'count') return new Intl.NumberFormat(displayLocale).format(Number(values[key]));
      return values[key];
    });
  }
  return fallbackDiagnostic[column];
}

function localizeLabel(label: string, column: TranslationColumn, displayLocale: LocaleCode): string {
  const exact = labels.get(label);
  if (exact) return exact[column];

  // Keep the original layer and file names, including quotes or placeholders they contain.
  const named = /^(Layer|PSD layer|PSD mask|PSD real mask|Batch image|Batch output) "(.*)"(?: (.+))?$/s.exec(label);
  if (named) {
    const [, scope, name, field] = named;
    const translatedName = `${translateLabelPart(scope, column)} "${name}"`;
    if (!field) return translatedName;
    const adjustment = /^adjustment (.+)$/.exec(field);
    const fields = adjustment ? ['adjustment', adjustment[1]] : [field];
    return [translatedName, ...fields.map((part) => translateLabelPart(part, column))].join(' · ');
  }

  const numbered = /^Layer (\d+)(?: (\w+))?$/.exec(label);
  if (numbered) {
    const [, number, field] = numbered;
    const translatedLayer = `${translateLabelPart('Layer', column)} ${new Intl.NumberFormat(displayLocale).format(Number(number))}`;
    return field ? `${translatedLayer} · ${translateLabelPart(field, column)}` : translatedLayer;
  }

  const dimension = /^(.+) (width|height)$/s.exec(label);
  if (dimension) return `${translateLabelPart(dimension[1], column)} · ${translateLabelPart(dimension[2], column)}`;
  return label;
}

function translateLabelPart(text: string, column: TranslationColumn): string {
  return labels.get(text)?.[column] ?? text;
}
