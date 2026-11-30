import { builtInThemeCatalog } from '@shared/themes/catalog';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from '@shared/security/csp';
import {
  APP_ENTRY_URL,
  isAllowedRequestUrl,
  isExternalUrlAllowed,
  type RequestPolicy,
} from '@shared/security/requests';
import {
  DEFAULT_THEME_IDS,
  resolveTheme,
  themeCssVariables,
  WORKSPACE_COLORS,
  type Theme,
} from '@shared/themes';
import { vterminalDark } from '@shared/themes/vterminalDark';
import { vterminalLight } from '@shared/themes/vterminalLight';

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

describe('content security policy', () => {
  const prod = directives(contentSecurityPolicy({ dev: false }));

  it('denies by default and only allows the app origin for scripts', () => {
    expect(prod.get('default-src')).toEqual(["'none'"]);
    expect(prod.get('script-src')).toEqual(["'self'"]);
    expect(prod.get('object-src')).toEqual(["'none'"]);
    expect(prod.get('frame-src')).toEqual(["'none'"]);
    expect(prod.get('base-uri')).toEqual(["'none'"]);
    expect(prod.get('form-action')).toEqual(["'none'"]);
    expect(prod.get('connect-src')).toEqual(["'self'"]);
  });

  it('never allows eval or remote hosts in production', () => {
    const policy = contentSecurityPolicy({ dev: false });
    expect(policy).not.toMatch(/unsafe-eval|wasm-unsafe-eval/);
    expect(policy).not.toMatch(/https?:|wss?:|\*/);
    expect(prod.get('script-src')).not.toContain("'unsafe-inline'");
  });

  it('dev mode only adds localhost and inline scripts for the Vite client', () => {
    const dev = directives(contentSecurityPolicy({ dev: true }));
    expect(dev.get('script-src')).toEqual(["'self'", "'unsafe-inline'"]);
    expect(dev.get('connect-src')).toEqual(["'self'", 'ws://localhost:*', 'http://localhost:*']);
    expect(dev.get('default-src')).toEqual(["'none'"]);
  });
});

describe('request policy', () => {
  const prod: RequestPolicy = { devOrigin: null, allowDevTools: false };
  const dev: RequestPolicy = { devOrigin: 'http://localhost:5173', allowDevTools: true };

  it('allows the app protocol only for our host', () => {
    expect(isAllowedRequestUrl(APP_ENTRY_URL, prod)).toBe(true);
    expect(isAllowedRequestUrl('app://vterminal/assets/x.js', prod)).toBe(true);
    expect(isAllowedRequestUrl('app://other/index.html', prod)).toBe(false);
  });

  it('blocks every network scheme in production', () => {
    for (const url of [
      'https://example.com/',
      'http://localhost:5173/',
      'http://127.0.0.1/',
      'ws://localhost:5173/',
      'wss://example.com/',
      'ftp://example.com/',
      'file:///etc/passwd',
      'chrome-extension://abc/x',
      'devtools://devtools/bundled/x',
      'not a url',
      '',
    ]) {
      expect(isAllowedRequestUrl(url, prod), url).toBe(false);
    }
  });

  it('allows data and our own blobs', () => {
    expect(isAllowedRequestUrl('data:image/png;base64,AA==', prod)).toBe(true);
    expect(isAllowedRequestUrl('blob:app://vterminal/1234', prod)).toBe(true);
    expect(isAllowedRequestUrl('blob:https://evil.com/1234', prod)).toBe(false);
  });

  it('allows the dev server only in development and only its port', () => {
    expect(isAllowedRequestUrl('http://localhost:5173/src/main.tsx', dev)).toBe(true);
    expect(isAllowedRequestUrl('ws://localhost:5173/', dev)).toBe(true);
    expect(isAllowedRequestUrl('http://localhost:5174/', dev)).toBe(false);
    expect(isAllowedRequestUrl('http://example.com:5173/', dev)).toBe(false);
    expect(isAllowedRequestUrl('https://localhost:5173/', dev)).toBe(false);
    expect(isAllowedRequestUrl('blob:http://localhost:5173/x', dev)).toBe(true);
    expect(isAllowedRequestUrl('devtools://devtools/bundled/x', dev)).toBe(true);
  });

  it('external links: only http(s) and mailto', () => {
    expect(isExternalUrlAllowed('https://example.com')).toBe(true);
    expect(isExternalUrlAllowed('http://example.com')).toBe(true);
    expect(isExternalUrlAllowed('mailto:a@b.c')).toBe(true);
    for (const url of [
      'file:///Applications/Calculator.app',
      'javascript:alert(1)',
      'vscode://x',
      'ssh://h',
      'relative',
      '',
    ]) {
      expect(isExternalUrlAllowed(url), url).toBe(false);
    }
  });
});

const COLOR = /^(#[0-9a-f]{6}|rgba\(\s*\d{1,3},\s*\d{1,3},\s*\d{1,3},\s*(0|1|0?\.\d+)\s*\))$/i;
const HEX = /^#[0-9a-f]{6}$/i;

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('themes', () => {
  const template = vterminalDark;

  it('includes the default dark and light themes with unique ids', () => {
    expect(builtInThemeCatalog.map((t) => t.id)).toEqual(
      expect.arrayContaining([DEFAULT_THEME_IDS.dark, DEFAULT_THEME_IDS.light]),
    );
    expect(new Set(builtInThemeCatalog.map((t) => t.id)).size).toBe(builtInThemeCatalog.length);
    expect(builtInThemeCatalog.some((t) => t.kind === 'dark')).toBe(true);
    expect(builtInThemeCatalog.some((t) => t.kind === 'light')).toBe(true);
  });

  for (const theme of builtInThemeCatalog) {
    describe(theme.id, () => {
      it('defines every colour token with valid syntax', () => {
        for (const group of ['ui', 'workspace', 'terminal', 'syntax'] as const) {
          const colors = theme[group] as Readonly<Record<string, string>>;
          const expected = template[group] as Readonly<Record<string, string>>;
          expect(Object.keys(colors).sort(), group).toEqual(Object.keys(expected).sort());
          for (const [key, value] of Object.entries(colors))
            expect(value, `${group}.${key}`).toMatch(COLOR);
        }
        expect(Object.keys(theme.workspace).sort()).toEqual([...WORKSPACE_COLORS].sort());
        expect(theme.terminal.findMatchBackground).toMatch(HEX);
        expect(theme.terminal.findActiveMatchBackground).toMatch(HEX);
      });

      it('meets WCAG AA contrast for text', () => {
        for (const surface of ['surface', 'chrome', 'elevated', 'paneHeader'] as const) {
          for (const text of ['text', 'textMuted'] as const) {
            expect(
              contrast(theme.ui[text], theme.ui[surface]),
              `${text} on ${surface}`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(
          contrast(theme.terminal.foreground, theme.terminal.background),
        ).toBeGreaterThanOrEqual(4.5);
        expect(contrast(theme.ui.accentText, theme.ui.accent)).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(theme.terminal.foreground, theme.terminal.findMatchBackground),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(theme.terminal.foreground, theme.terminal.findActiveMatchBackground),
        ).toBeGreaterThanOrEqual(4.5);
      });
    });
  }

  it('resolves follow-system, explicit kinds and fallbacks', () => {
    const selection = {
      colorScheme: 'system' as const,
      darkTheme: vterminalDark.id,
      lightTheme: vterminalLight.id,
    };
    expect(resolveTheme(selection, true)).toBe(vterminalDark);
    expect(resolveTheme(selection, false)).toBe(vterminalLight);
    expect(resolveTheme({ ...selection, colorScheme: 'dark' }, false)).toBe(vterminalDark);
    expect(resolveTheme({ ...selection, colorScheme: 'light' }, true)).toBe(vterminalLight);
    expect(resolveTheme({ ...selection, darkTheme: 'missing' }, true)).toBe(vterminalDark);
    // A light theme chosen for the dark slot is ignored.
    expect(resolveTheme({ ...selection, darkTheme: vterminalLight.id }, true)).toBe(vterminalDark);
    const custom: Theme = { ...vterminalDark, id: 'custom-dark' };
    expect(
      resolveTheme({ ...selection, darkTheme: 'custom-dark' }, true, [
        ...builtInThemeCatalog,
        custom,
      ]),
    ).toBe(custom);
    expect(resolveTheme({ ...selection, darkTheme: 'x' }, true, [])).toBe(vterminalDark);
    expect(resolveTheme({ ...selection, lightTheme: 'x' }, false, [])).toBe(vterminalLight);
  });

  it('exposes CSS variables with kebab-case names', () => {
    const vars = themeCssVariables(vterminalDark);
    expect(vars['--color-surface']).toBe(vterminalDark.ui.surface);
    expect(vars['--color-text-muted']).toBe(vterminalDark.ui.textMuted);
    expect(vars['--color-drop-zone-border']).toBe(vterminalDark.ui.dropZoneBorder);
    expect(vars['--workspace-blue']).toBe(vterminalDark.workspace.blue);
    expect(vars['--syntax-keyword']).toBe(vterminalDark.syntax.keyword);
    expect(Object.keys(vars).every((name) => /^--[a-z]+(-[a-z]+)*$/.test(name))).toBe(true);
    expect(vars['--terminal-background']).toBe(vterminalDark.terminal.background);
    expect(vars['--terminal-foreground']).toBe(vterminalDark.terminal.foreground);
    expect(Object.keys(vars)).toHaveLength(
      Object.keys(vterminalDark.ui).length +
        Object.keys(vterminalDark.workspace).length +
        Object.keys(vterminalDark.syntax).length +
        2,
    );
  });
});
