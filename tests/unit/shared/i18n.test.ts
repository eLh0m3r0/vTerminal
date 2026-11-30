import { describe, expect, it } from 'vitest';
import '@shared/i18n/all';
import { createTranslator, dictionaryOf, LOCALES, resolveLocale } from '@shared/i18n';
import { isPluralMessage, type PluralMessage } from '@shared/i18n/types';

type Leaf = string | PluralMessage;

/** Flattens a message tree into dotted key → leaf. */
function flatten(tree: unknown, prefix = ''): Map<string, Leaf> {
  const out = new Map<string, Leaf>();
  for (const [key, value] of Object.entries(tree as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string' || isPluralMessage(value)) out.set(path, value);
    else if (typeof value === 'object' && value !== null)
      for (const [k, leaf] of flatten(value, path)) out.set(k, leaf);
    else throw new Error(`unexpected value at ${path}`);
  }
  return out;
}

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort();

function leafTexts(leaf: Leaf): string[] {
  return typeof leaf === 'string'
    ? [leaf]
    : Object.values(leaf.$plural).filter((t) => typeof t === 'string');
}

const en = flatten(dictionaryOf('en'));
const cs = flatten(dictionaryOf('cs'));

describe('en/cs parity', () => {
  it('has identical key sets', () => {
    expect([...cs.keys()].sort()).toEqual([...en.keys()].sort());
    expect(en.size).toBeGreaterThan(100);
  });

  it('has no empty strings in any locale', () => {
    for (const locale of LOCALES) {
      for (const [key, leaf] of flatten(dictionaryOf(locale))) {
        for (const text of leafTexts(leaf)) expect(text.trim(), `${locale}:${key}`).not.toBe('');
      }
    }
  });

  it('uses the same placeholders in both languages', () => {
    for (const [key, enLeaf] of en) {
      const csLeaf = cs.get(key) as Leaf;
      const expected = new Set(leafTexts(enLeaf).flatMap(placeholders));
      for (const text of leafTexts(csLeaf)) {
        for (const name of placeholders(text))
          expect(expected.has(name), `cs:${key} has unexpected {${name}}`).toBe(true);
      }
      const csAll = new Set(leafTexts(csLeaf).flatMap(placeholders));
      for (const name of expected) expect(csAll.has(name), `cs:${key} lacks {${name}}`).toBe(true);
    }
  });

  it('plural messages cover the plural categories of each language', () => {
    for (const [key, enLeaf] of en) {
      const csLeaf = cs.get(key) as Leaf;
      expect(isPluralMessage(csLeaf), key).toBe(isPluralMessage(enLeaf));
      if (isPluralMessage(enLeaf) && isPluralMessage(csLeaf)) {
        expect(Object.keys(enLeaf.$plural).sort(), key).toEqual(
          expect.arrayContaining(['one', 'other']),
        );
        expect(Object.keys(csLeaf.$plural).sort(), key).toEqual(
          expect.arrayContaining(['few', 'many', 'one', 'other']),
        );
        for (const text of [...leafTexts(enLeaf), ...leafTexts(csLeaf)])
          expect(placeholders(text), key).toContain('count');
      }
    }
  });

  it('the plural categories used match Intl.PluralRules', () => {
    expect(new Intl.PluralRules('cs').resolvedOptions().pluralCategories.sort()).toEqual([
      'few',
      'many',
      'one',
      'other',
    ]);
    expect(new Intl.PluralRules('en').resolvedOptions().pluralCategories.sort()).toEqual([
      'one',
      'other',
    ]);
  });
});

describe('translator', () => {
  it('interpolates parameters and leaves unknown placeholders', () => {
    const { t } = createTranslator('en');
    expect(t('commands.tab.goto', { n: 3 })).toBe('Go to Tab 3');
    expect(t('commands.tab.goto')).toBe('Go to Tab {n}');
    expect(t('terminal.exit.code', { code: 0 })).toBe('Process exited with code 0');
  });

  it('selects English plurals', () => {
    const { t } = createTranslator('en');
    expect(t('workspaces.tabCount', { count: 1 })).toBe('1 tab');
    expect(t('workspaces.tabCount', { count: 2 })).toBe('2 tabs');
    expect(t('workspaces.tabCount', { count: 0 })).toBe('0 tabs');
  });

  it('selects Czech plurals', () => {
    const { t } = createTranslator('cs');
    expect(t('workspaces.tabCount', { count: 1 })).toBe('1 karta');
    expect(t('workspaces.tabCount', { count: 2 })).toBe('2 karty');
    expect(t('workspaces.tabCount', { count: 4 })).toBe('4 karty');
    expect(t('workspaces.tabCount', { count: 5 })).toBe('5 karet');
    expect(t('workspaces.tabCount', { count: 22 })).toBe('22 karet');
    expect(t('workspaces.tabCount', { count: 1.5 })).toBe('1.5 karty');
  });

  it('translates to Czech', () => {
    expect(createTranslator('cs').t('common.cancel')).toBe('Zrušit');
    expect(createTranslator('cs').locale).toBe('cs');
  });

  it('falls back to the key for unknown keys', () => {
    const { t } = createTranslator('cs');
    // Casting on purpose: simulates a key missing from every dictionary.
    expect(t('does.not.exist' as Parameters<typeof t>[0])).toBe('does.not.exist');
    expect(t('commands' as Parameters<typeof t>[0])).toBe('commands');
  });
});

describe('resolveLocale', () => {
  it('honours an explicit setting', () => {
    expect(resolveLocale('cs', ['en-US'])).toBe('cs');
    expect(resolveLocale('en', ['cs-CZ'])).toBe('en');
  });

  it('follows the first supported system language', () => {
    expect(resolveLocale('system', ['cs-CZ'])).toBe('cs');
    expect(resolveLocale('system', ['sk-SK'])).toBe('cs');
    expect(resolveLocale('system', ['en-US', 'cs-CZ'])).toBe('en');
    expect(resolveLocale('system', ['de-DE', 'cs'])).toBe('cs');
    expect(resolveLocale('system', ['de-DE'])).toBe('en');
    expect(resolveLocale('system', [])).toBe('en');
    expect(resolveLocale('system', ['CS_cz'])).toBe('cs');
  });
});
