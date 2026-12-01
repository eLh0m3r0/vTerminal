import { describe, expect, it } from 'vitest';
import { parse } from '@shared/schema';
import { DEFAULT_THEME_IDS, resolveTheme, type Theme } from '@shared/themes';
import { builtInThemeCatalog } from '@shared/themes/catalog';
import { withAccent } from '@shared/themes/accent';
import {
  ANSI_MIN_CONTRAST,
  buildTheme,
  completeTheme,
  deriveSurfaces,
  SIDEBAR_MIN_STEP,
} from '@shared/themes/build';
import {
  alpha,
  composite,
  contrastRatio,
  ensureContrast,
  formatColor,
  isColor,
  lightness,
  mix,
  parseColor,
} from '@shared/themes/color';
import {
  exportThemeJson,
  importTheme,
  parseGhosttyTheme,
  parseItermColors,
  slug,
  ThemeImportError,
  themeNameFromFile,
  uniqueThemeId,
  uniqueThemeName,
} from '@shared/themes/importers';
import { themeSchema } from '@shared/themes/schema';
import { SYNTAX_COLOR_KEYS, TOKEN_LISTS_COMPLETE, UI_COLOR_KEYS } from '@shared/themes/tokens';
import { defaultSettings } from '@shared/settings';
import { availableThemes, themeForSettings } from '@shared/settings/theme';

const opaque = (color: string, base: string): string => composite(color, base);

const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

describe('built-in themes', () => {
  it('has at least 8 dark and 4 light themes with unique ids and names', () => {
    expect(builtInThemeCatalog.filter((t) => t.kind === 'dark').length).toBeGreaterThanOrEqual(8);
    expect(builtInThemeCatalog.filter((t) => t.kind === 'light').length).toBeGreaterThanOrEqual(4);
    expect(new Set(builtInThemeCatalog.map((t) => t.id)).size).toBe(builtInThemeCatalog.length);
    expect(new Set(builtInThemeCatalog.map((t) => t.name)).size).toBe(builtInThemeCatalog.length);
    expect(TOKEN_LISTS_COMPLETE).toBe(true);
  });

  for (const theme of builtInThemeCatalog) {
    describe(theme.name, () => {
      it('passes the custom-theme schema (complete, valid colours)', () => {
        expect(parse(themeSchema, theme).ok).toBe(true);
      });

      it('keeps syntax colours and status colours readable on the editor surface', () => {
        for (const key of SYNTAX_COLOR_KEYS) {
          const ratio = contrastRatio(
            opaque(theme.syntax[key], theme.ui.surface),
            theme.ui.surface,
          );
          expect(ratio, key).toBeGreaterThanOrEqual(key === 'comment' ? 3 : 4.5);
        }
        for (const key of ['danger', 'warning', 'success', 'info'] as const)
          expect(contrastRatio(theme.ui[key], theme.ui.surface), key).toBeGreaterThanOrEqual(3);
      });

      it('keeps secondary and tertiary text readable (AA) on every surface it is drawn on', () => {
        // Muted and faint text carry information (status bar, sidebar, hints, counts).
        for (const key of ['text', 'textMuted', 'textFaint'] as const) {
          for (const surface of [
            'surface',
            'chrome',
            'sidebar',
            'elevated',
            'paneHeader',
          ] as const) {
            expect(
              contrastRatio(theme.ui[key], theme.ui[surface]),
              `${key} on ${surface}`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      it('keeps selected text readable on the selection', () => {
        for (const surface of [
          theme.ui.surface,
          theme.ui.chrome,
          theme.ui.sidebar,
          theme.ui.elevated,
        ]) {
          const background = opaque(theme.ui.selected, surface);
          expect(contrastRatio(theme.ui.selectedText, background)).toBeGreaterThanOrEqual(4.5);
        }
      });

      it('paints selection and hover as neutral steps, never in the accent hue', () => {
        // docs/DESIGN.md: structure is grey; the accent marks focus, state and the primary action.
        for (const token of ['selected', 'hover'] as const) {
          const { r, g, b } = parseColor(opaque(theme.ui[token], '#808080')) ?? {
            r: 0,
            g: 0,
            b: 0,
          };
          expect(Math.max(r, g, b) - Math.min(r, g, b), token).toBeLessThanOrEqual(2);
          const step = Math.abs(
            lightness(opaque(theme.ui[token], theme.ui.sidebar)) - lightness(theme.ui.sidebar),
          );
          expect(step, `${token} visible on the side panels`).toBeGreaterThanOrEqual(
            token === 'selected' ? 3 : 1.5,
          );
        }
      });

      it('keeps all 16 ANSI colours legible as text on the terminal background', () => {
        // Black on a dark theme is a background colour by convention; everything else, including
        // (bright) white on a light theme, must be readable text.
        for (const key of ANSI_KEYS) {
          if (theme.kind === 'dark' && key === 'black') continue;
          expect(
            contrastRatio(theme.terminal[key], theme.terminal.background),
            key,
          ).toBeGreaterThanOrEqual(ANSI_MIN_CONTRAST);
        }
      });

      it('sets the side panels a perceptible step below the work area, chrome bars between', () => {
        const work = lightness(theme.ui.surface);
        const side = lightness(theme.ui.sidebar);
        const bars = lightness(theme.ui.chrome);
        expect(work - side, 'sidebar below work area').toBeGreaterThanOrEqual(SIDEBAR_MIN_STEP);
        expect(work - side, 'not glaring').toBeLessThanOrEqual(10);
        expect(bars, 'chrome no darker than the side panels').toBeGreaterThanOrEqual(side - 0.01);
        expect(bars, 'chrome no lighter than the work area').toBeLessThanOrEqual(work + 0.01);
        // The terminal fills the work area: same tone, so panes read as one clean surface.
        expect(Math.abs(lightness(theme.terminal.background) - work)).toBeLessThan(1.5);
      });

      it('keeps hairline borders and dividers visible on every surface', () => {
        for (const surface of ['surface', 'chrome', 'sidebar', 'paneHeader'] as const) {
          const base = theme.ui[surface];
          const step = Math.abs(lightness(opaque(theme.ui.border, base)) - lightness(base));
          expect(step, `border on ${surface}`).toBeGreaterThanOrEqual(2);
        }
        const divider = Math.abs(lightness(theme.ui.divider) - lightness(theme.ui.surface));
        expect(divider, 'divider on the work area').toBeGreaterThanOrEqual(3);
      });

      it('draws the pane frame visibly against the work area and the chrome, accent when focused', () => {
        // The frame (--pane-frame = borderStrong) is painted over the chrome gutter around the panes.
        const frame = opaque(theme.ui.borderStrong, theme.ui.chrome);
        expect(contrastRatio(frame, theme.ui.chrome), 'frame on chrome').toBeGreaterThanOrEqual(
          1.3,
        );
        expect(contrastRatio(frame, theme.ui.surface), 'frame on work area').toBeGreaterThanOrEqual(
          1.3,
        );
        expect(
          contrastRatio(theme.ui.accent, theme.ui.chrome),
          'focused frame on chrome',
        ).toBeGreaterThanOrEqual(3);
        expect(
          contrastRatio(theme.ui.accent, theme.ui.surface),
          'focused frame on work area',
        ).toBeGreaterThanOrEqual(3);
      });

      it('has a kind that matches its background', () => {
        expect(contrastRatio(theme.terminal.background, '#000000') < 6).toBe(theme.kind === 'dark');
      });
    });
  }
});

describe('the default vTerminal pair', () => {
  for (const id of ['vterminal-dark', 'vterminal-light']) {
    const theme = builtInThemeCatalog.find((candidate) => candidate.id === id) as Theme;
    it(`has three distinct text tiers (${id})`, () => {
      // Primary, secondary, tertiary: each a clear step apart on the side panels, all ≥ 4.5:1.
      const on = (key: 'text' | 'textMuted' | 'textFaint'): number =>
        contrastRatio(theme.ui[key], theme.ui.sidebar);
      expect(on('text') - on('textMuted')).toBeGreaterThanOrEqual(4);
      expect(on('textMuted') - on('textFaint')).toBeGreaterThanOrEqual(2);
      expect(on('textFaint')).toBeGreaterThanOrEqual(4.5);
    });
    it(`keeps the chrome bars close to the work area (${id})`, () => {
      const work = lightness(theme.ui.surface);
      const side = lightness(theme.ui.sidebar);
      const position = (lightness(theme.ui.chrome) - side) / (work - side);
      expect(position).toBeGreaterThanOrEqual(0.5);
      expect(position).toBeLessThanOrEqual(0.8);
    });
  }
});

describe('surface hierarchy', () => {
  it('derives the side panels for palettes whose chrome is lighter than the work area', () => {
    const surfaces = deriveSurfaces('#191724', '#1f1d2e');
    expect(lightness('#191724') - lightness(surfaces.sidebar)).toBeGreaterThanOrEqual(3.5);
    expect(lightness(surfaces.chrome)).toBeGreaterThan(lightness(surfaces.sidebar));
  });

  it("uses the palette's own chrome as side panels when it is already a step darker", () => {
    expect(deriveSurfaces('#1e1e2e', '#181825').sidebar).toBe('#181825');
    expect(deriveSurfaces('#ffffff', '#f0f0f2').sidebar).toBe('#f0f0f2');
  });

  it('fills in the side panels of custom themes saved before the token existed', () => {
    const built = buildTheme({
      id: 'custom-old',
      name: 'Old',
      kind: 'light',
      surface: '#fdf6e3',
      chrome: '#fdf6e3',
      elevated: '#ffffff',
      text: '#333333',
      textMuted: '#555555',
      textFaint: '#666666',
      accent: '#268bd2',
      danger: '#dc322f',
      warning: '#b58900',
      success: '#859900',
      info: '#2aa198',
      terminal: { foreground: '#333333', ansi: Array(16).fill('#777777') as never },
      syntax: Object.fromEntries(SYNTAX_COLOR_KEYS.map((key) => [key, '#444444'])) as never,
    });
    const { sidebar: _dropped, ...ui } = built.ui;
    const parsed = parse(themeSchema, { ...built, ui });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(lightness(parsed.value.ui.surface) - lightness(parsed.value.ui.sidebar)).toBeGreaterThan(
      SIDEBAR_MIN_STEP,
    );
    expect(completeTheme(built)).toBe(built);
  });
});

describe('colour helpers', () => {
  it('parses and formats the token forms', () => {
    expect(parseColor('#abc')).toEqual({ r: 170, g: 187, b: 204, a: 1 });
    expect(parseColor('#11223380')?.a).toBeCloseTo(0.5, 2);
    expect(parseColor('rgba(1, 2, 3, 0.5)')).toEqual({ r: 1, g: 2, b: 3, a: 0.5 });
    expect(parseColor('rgb(300, 0, 0)')).toBeNull();
    expect(isColor('red')).toBe(false);
    expect(formatColor({ r: 255, g: 0, b: 0, a: 1 })).toBe('#ff0000');
    expect(alpha('#ff0000', 0.25)).toBe('rgba(255, 0, 0, 0.25)');
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(composite('rgba(255, 255, 255, 0.5)', '#000000')).toBe('#808080');
  });

  it('nudges colours to the requested contrast in the right direction', () => {
    const dark = ensureContrast('#444444', '#111111', 4.5);
    expect(contrastRatio(dark, '#111111')).toBeGreaterThanOrEqual(4.5);
    const light = ensureContrast('#cccccc', '#ffffff', 4.5);
    expect(contrastRatio(light, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(ensureContrast('#ffffff', '#000000', 4.5)).toBe('#ffffff');
  });
});

describe('accent override and theme selection', () => {
  it('replaces accent-derived tokens and keeps text readable', () => {
    for (const theme of builtInThemeCatalog) {
      const accented = withAccent(theme, '#e5484d');
      expect(accented.ui.accent).not.toBe(theme.ui.accent);
      expect(contrastRatio(accented.ui.accentText, accented.ui.accent)).toBeGreaterThanOrEqual(4.5);
      expect(accented.terminal).toBe(theme.terminal);
    }
    expect(withAccent(builtInThemeCatalog[0] as Theme, '')).toBe(builtInThemeCatalog[0]);
  });

  it('resolves custom themes from settings and applies the accent', () => {
    const custom: Theme = { ...(builtInThemeCatalog[0] as Theme), id: 'custom-mine', name: 'Mine' };
    const values = {
      ...defaultSettings(),
      'appearance.colorScheme': 'dark' as const,
      'appearance.darkTheme': 'custom-mine',
      'appearance.customThemes': [custom],
      'appearance.accentColor': '#30a46c',
    };
    expect(availableThemes(values)).toHaveLength(builtInThemeCatalog.length + 1);
    const theme = themeForSettings(values, false);
    expect(theme.id).toBe('custom-mine');
    expect(theme.ui.accent).not.toBe(custom.ui.accent);
    expect(resolveTheme({ colorScheme: 'light', darkTheme: '', lightTheme: '' }, true).id).toBe(
      DEFAULT_THEME_IDS.light,
    );
  });
});

const GHOSTTY = `# Example Ghostty theme
palette = 0=#1d1f21
palette = 1=#cc6666
palette = 2=#b5bd68
palette = 3=#f0c674
palette = 4=#81a2be
palette = 5=#b294bb
palette = 6=#8abeb7
palette = 7=#c5c8c6
palette = 8=#666666
palette = 9=#d54e53
palette = 10=#b9ca4a
palette = 11=#e7c547
palette = 12=#7aa6da
palette = 13=#c397d8
palette = 14=#70c0b1
palette = 15=#eaeaea
background = 1d1f21
foreground = c5c8c6
cursor-color = c5c8c6
selection-background = 373b41
`;

function itermEntry(name: string, [r, g, b]: readonly [number, number, number]): string {
  return `<key>${name}</key>
<dict>
  <key>Alpha Component</key><real>1</real>
  <key>Blue Component</key><real>${b / 255}</real>
  <key>Color Space</key><string>sRGB</string>
  <key>Green Component</key><real>${g / 255}</real>
  <key>Red Component</key><real>${r / 255}</real>
</dict>`;
}

const ANSI: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [205, 49, 49], [13, 188, 121], [229, 229, 16], [36, 114, 200], [188, 63, 188],
  [17, 168, 205], [229, 229, 229], [102, 102, 102], [241, 76, 76], [35, 209, 139],
  [245, 245, 67], [59, 142, 234], [214, 112, 214], [41, 184, 219], [255, 255, 255],
]; // prettier-ignore

const ITERM = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${ANSI.map((rgb, index) => itermEntry(`Ansi ${index} Color`, rgb)).join('\n')}
${itermEntry('Background Color', [250, 250, 250])}
${itermEntry('Foreground Color', [56, 58, 66])}
${itermEntry('Cursor Color', [82, 139, 255])}
${itermEntry('Selection Color', [229, 229, 230])}
</dict>
</plist>
`;

describe('theme import / export', () => {
  it('imports a Ghostty theme into a complete dark theme', () => {
    const theme = parseGhosttyTheme(GHOSTTY, 'Tomorrow Night', 'custom-x');
    expect(parse(themeSchema, theme).ok).toBe(true);
    expect(theme.kind).toBe('dark');
    expect(theme.terminal.background).toBe('#1d1f21');
    expect(theme.terminal.brightBlue).toBe('#7aa6da');
    expect(theme.terminal.selectionBackground).toBe('#373b41');
    for (const key of UI_COLOR_KEYS) expect(isColor(theme.ui[key]), key).toBe(true);
  });

  it('imports an iTerm2 preset into a complete light theme', () => {
    const theme = parseItermColors(ITERM, 'Paper', 'custom-paper');
    expect(parse(themeSchema, theme).ok).toBe(true);
    expect(theme.kind).toBe('light');
    expect(theme.terminal.background).toBe('#fafafa');
    expect(theme.terminal.red).toBe('#cd3131');
    expect(contrastRatio(theme.ui.text, theme.ui.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('rejects unrecognised and incomplete files with a typed error', () => {
    expect(() => parseGhosttyTheme('font-size = 12', 'x', 'custom-x')).toThrow(ThemeImportError);
    expect(() => parseItermColors('<plist></plist>', 'x', 'custom-x')).toThrow(/not an iTerm2/);
    const missing = ITERM.replace(/<key>Ansi 3 Color<\/key>\s*<dict>[\s\S]*?<\/dict>/, '');
    expect(() => parseItermColors(missing, 'x', 'custom-x')).toThrow(/missing palette entries 3/);
    expect(() => importTheme('a.json', '{"ui": 1, "terminal": {}}', [], [])).toThrow(
      ThemeImportError,
    );
    expect(() => importTheme('a.json', '{nope', [], [])).toThrow(/not JSON/);
  });

  it('round-trips vTerminal JSON with a fresh id and name', () => {
    const source = builtInThemeCatalog.find((theme) => theme.id === 'nord') as Theme;
    const json = exportThemeJson(source);
    expect(JSON.parse(json)).toMatchObject({ vterminalTheme: 1, name: 'Nord' });
    expect(JSON.parse(json)).not.toHaveProperty('id');
    const imported = importTheme('nord.json', json, ['custom-nord'], ['Nord']);
    expect(imported.id).toBe('custom-nord-2');
    expect(imported.name).toBe('Nord 2');
    expect(imported.ui).toEqual(source.ui);
    expect(importTheme('Tomorrow Night', GHOSTTY, [], []).id).toBe('custom-tomorrow-night');
    expect(importTheme('Paper.itermcolors', ITERM, [], []).name).toBe('Paper');
  });

  it('names Ghostty and iTerm2 themes after their file, never with its extension', () => {
    expect(importTheme('/Users/me/themes/Rose.ghostty', GHOSTTY, [], []).name).toBe('Rose');
    expect(importTheme('Rose.conf', GHOSTTY, [], []).name).toBe('Rose');
    expect(importTheme('Paper.itermcolors', ITERM, [], []).name).toBe('Paper');
    expect(themeNameFromFile('Solarized Light.itermcolors')).toBe('Solarized Light');
    expect(themeNameFromFile('nord.toml')).toBe('nord');
    expect(themeNameFromFile('Tomorrow Night')).toBe('Tomorrow Night');
  });

  it('makes ids and names unique', () => {
    expect(slug('Rosé Pine — Moon!')).toBe('rose-pine-moon');
    expect(slug('***')).toBe('theme');
    expect(uniqueThemeId('Nord', ['custom-nord', 'custom-nord-2'])).toBe('custom-nord-3');
    expect(uniqueThemeName('Nord copy', ['Nord copy'])).toBe('Nord copy 2');
  });
});
