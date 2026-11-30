import type { Messages } from './locales/en';
import { enCore } from './locales/en/core';
import {
  isPluralMessage,
  type LocaleOf,
  type MessageLeaf,
  type MessageParams,
  type MessagePaths,
} from './types';

export type { MessageParams } from './types';

export const LOCALES = ['en', 'cs'] as const;
export type Locale = (typeof LOCALES)[number];
export type LanguageSetting = 'system' | Locale;
export type MessageKey = MessagePaths<Messages>;

/**
 * Loaded dictionaries. English is always here; other locales register themselves when their
 * module is imported (`./all` for main and tests; the renderer loads them on demand, see
 * renderer/i18n/locales.ts, to keep its initial chunk small).
 */
/** English, filled up with the Settings texts when they register (registerEnglishSettings). */
const english: Record<string, unknown> = { ...enCore };
const dictionaries: Partial<Record<Locale, LocaleOf<Messages>>> = {
  en: english as LocaleOf<Messages>,
};

/** The Settings texts of the English dictionary (the renderer loads them with Settings). */
export function registerEnglishSettings(settings: Messages['settings']): void {
  english.settings = settings;
}

export function registerLocale(locale: Locale, dictionary: LocaleOf<Messages>): void {
  dictionaries[locale] = dictionary;
}

export function hasLocale(locale: Locale): boolean {
  return dictionaries[locale] !== undefined;
}

export function dictionaryOf(locale: Locale): LocaleOf<Messages> | undefined {
  return dictionaries[locale];
}

/** Picks the UI locale from the setting and the OS's preferred languages (BCP 47 tags). */
export function resolveLocale(
  setting: LanguageSetting,
  systemLanguages: readonly string[],
): Locale {
  if (setting !== 'system') return setting;
  for (const tag of systemLanguages) {
    const language = tag.toLowerCase().split(/[-_]/)[0];
    if (language === 'cs' || language === 'sk') return 'cs';
    if (language === 'en') return 'en';
  }
  return 'en';
}

function lookup(tree: unknown, key: string): MessageLeaf | undefined {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || isPluralMessage(node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' || isPluralMessage(node) ? node : undefined;
}

const PLACEHOLDER = /\{(\w+)\}/g;

function interpolate(template: string, params: MessageParams | undefined): string {
  if (!params) return template;
  return template.replace(PLACEHOLDER, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

export type Translate = (key: MessageKey, params?: MessageParams) => string;

export interface Translator {
  readonly locale: Locale;
  readonly t: Translate;
}

/**
 * Creates a translator. Missing keys fall back to English and then to the key itself, so a
 * broken dictionary never crashes the UI (the parity test keeps that from happening).
 */
export function createTranslator(locale: Locale): Translator {
  const rules = new Intl.PluralRules(locale);
  // A locale that is not loaded (yet) shows English rather than keys.
  const dictionary = dictionaries[locale] ?? english;
  const t: Translate = (key, params) => {
    const leaf = lookup(dictionary, key) ?? lookup(english, key);
    if (leaf === undefined) return key;
    if (typeof leaf === 'string') return interpolate(leaf, params);
    const count = Number(params?.count ?? 0);
    const category = rules.select(count);
    return interpolate(leaf.$plural[category] ?? leaf.$plural.other, params);
  };
  return { locale, t };
}
