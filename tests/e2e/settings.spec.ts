/**
 * Settings item, themes, keyboard shortcuts and the command palette, end to end.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  answerDialogs,
  answerNextMenu,
  launchApp,
  launchWithWorkspace,
  paneCount,
  terminalText,
} from './helpers/app';

const settingsFile = (home: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as Record<string, unknown>;

async function openSettings(page: Page, section?: string): Promise<void> {
  await page.keyboard.press('Meta+,');
  await expect(page.locator('.settings')).toBeVisible();
  if (section) await page.locator(`.settings__section[data-section="${section}"]`).click();
}

const cssVar = (page: Page, name: string): Promise<string> =>
  page.evaluate((n) => document.documentElement.style.getPropertyValue(n), name);

const row = (page: Page, key: string) => page.locator(`[data-setting="${key}"]`);

test('theme, appearance, font and language change live; reset and search work', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, home } = vt;
    await openSettings(page, 'appearance');

    await row(page, 'appearance.colorScheme').getByRole('radio', { name: 'Light' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await row(page, 'appearance.colorScheme').getByRole('radio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // Hover previews a theme everywhere; leaving restores; clicking chooses it.
    const nord = page.locator('.theme-card[data-theme-id="nord"] .theme-card__button');
    await nord.hover();
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#2e3440');
    await page.locator('.settings-section__title').hover();
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#1e1f24');
    await nord.click();
    await expect.poll(() => settingsFile(home)['appearance.darkTheme']).toBe('nord');
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#2e3440');
    await expect(page.locator('.theme-card[data-theme-id="nord"]')).toHaveClass(/selected/);

    // Accent colour, density and tab bar position apply at once.
    await row(page, 'appearance.accentColor').locator('input.text-field').fill('#e5484d');
    await row(page, 'appearance.accentColor').locator('input.text-field').press('Enter');
    await expect.poll(() => cssVar(page, '--color-accent')).not.toBe('#88c0d0');
    await row(page, 'appearance.density').getByRole('radio', { name: 'Compact' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    await row(page, 'appearance.tabBarPosition').getByRole('radio', { name: 'Bottom' }).click();
    await expect(page.locator('.app')).toHaveAttribute('data-tab-bar', 'bottom');
    await expect(page.locator('.title-strip')).toBeVisible();
    await row(page, 'appearance.workspacesSide').getByRole('radio', { name: 'Right' }).click();
    await expect(page.locator('.app')).toHaveAttribute('data-workspaces-side', 'right');
    await row(page, 'appearance.uiFontSize').getByRole('spinbutton').fill('15');
    await row(page, 'appearance.uiFontSize').getByRole('spinbutton').press('Enter');
    await expect.poll(() => cssVar(page, '--text-md')).toBe('15px');

    // Window translucency and opacity reach the native window.
    await row(page, 'appearance.vibrancy').getByRole('switch').click();
    await expect(page.locator('html')).toHaveAttribute('data-vibrancy', 'on');
    await row(page, 'appearance.windowOpacity').locator('input[type="range"]').fill('0.8');
    await expect
      .poll(() =>
        vt.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getOpacity()),
      )
      .toBeCloseTo(0.8, 2);

    // Per-setting reset removes the key from settings.json.
    await expect(row(page, 'appearance.density')).toHaveAttribute('data-modified', 'true');
    await row(page, 'appearance.density').getByRole('button', { name: /Reset/ }).click();
    await expect.poll(() => 'appearance.density' in settingsFile(home)).toBe(false);
    await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');

    // Terminal font size applies to the open terminal.
    await page.locator('.settings__section[data-section="terminal"]').click();
    await row(page, 'terminal.fontSize').getByRole('button', { name: 'Increase' }).click();
    await expect.poll(() => settingsFile(home)['terminal.fontSize']).toBe(14);

    // Search across sections, then an empty result.
    const search = page.locator('.settings__search-input');
    await search.fill('cursor');
    await expect(row(page, 'terminal.cursorStyle')).toBeVisible();
    await expect(row(page, 'appearance.density')).toHaveCount(0);
    await search.fill('zzzz');
    await expect(page.locator('.settings__no-results')).toBeVisible();
    await search.fill('');

    // Language switches live, including the Czech labels of the settings themselves.
    await page.locator('.settings__section[data-section="general"]').click();
    await row(page, 'language').getByRole('radio', { name: 'Čeština' }).click();
    await expect(page.locator('.settings__section[data-section="general"]')).toHaveText('Obecné');
    await expect(row(page, 'language').locator('.setting-row__label')).toHaveText(/Jazyk/);
  } finally {
    await vt.dispose();
  }
});

test('external edits of settings.json are reflected in the settings UI; invalid values are flagged', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, home } = vt;
    await openSettings(page, 'terminal');
    const file = join(home, 'settings.json');
    const current = settingsFile(home);
    writeFileSync(
      file,
      JSON.stringify({
        ...current,
        'terminal.cursorStyle': 'bar',
        'terminal.fontSize': 'huge',
        x: 1,
      }),
    );
    await expect(
      row(page, 'terminal.cursorStyle').getByRole('radio', { name: 'Bar' }),
    ).toHaveAttribute('aria-checked', 'true');
    await expect(row(page, 'terminal.fontSize').locator('.setting-row__invalid')).toBeVisible();
    await row(page, 'terminal.fontSize').getByRole('button', { name: /Reset/ }).click();
    await expect.poll(() => 'terminal.fontSize' in settingsFile(home)).toBe(false);
    expect(settingsFile(home)).toMatchObject({ 'terminal.cursorStyle': 'bar', x: 1 });
    await expect(row(page, 'terminal.fontSize').locator('.setting-row__invalid')).toBeHidden();
  } finally {
    await vt.dispose();
  }
});

async function accelerator(app: ElectronApplication, id: string): Promise<string | undefined> {
  return app.evaluate(({ Menu }, commandId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(commandId);
    return item?.accelerator ?? undefined;
  }, id);
}

test('rebinding a shortcut: record, use, conflict resolution, reset, menus follow', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app, home } = vt;
    await openSettings(page, 'keybindings');
    await page.locator('.keybindings__search-input').fill('split right');
    const split = page.locator('[data-command="pane.splitRight"]');
    await split.getByRole('button', { name: 'Change shortcut for Split Right' }).click();
    await expect(split.locator('.keybinding-recorder')).toBeFocused();
    // A plain letter is refused (typing must keep working).
    await page.keyboard.press('e');
    await expect(split.locator('.keybinding-row__message')).toBeVisible();
    await page.keyboard.press('Meta+E');
    await expect.poll(() => settingsFile(home).keybindings).toEqual({ 'pane.splitRight': 'Cmd+E' });
    await expect(split.locator('.keycap')).toHaveText('⌘E');
    await expect.poll(() => accelerator(app, 'pane.splitRight')).toBe('Command+E');

    // Conflict: give Split Right ⌘T too, but only here.
    await split.getByRole('button', { name: 'Add shortcut to Split Right' }).click();
    await page.keyboard.press('Meta+T');
    await expect(split.locator('.keybinding-row__message--conflict')).toContainText(
      'New Terminal Tab',
    );
    await split.getByRole('button', { name: 'Use here only' }).click();
    await expect
      .poll(() => settingsFile(home).keybindings)
      .toEqual({ 'pane.splitRight': ['Cmd+E', 'Cmd+T'], 'tab.new': null });

    // The new shortcut works in the terminal.
    // Settings are a sheet over the window: Escape closes it, the layout is untouched.
    await page.locator('.settings__search-input').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings')).toHaveCount(0);
    await expect.poll(() => paneCount(page)).toBe(1);
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.press('Meta+E');
    await expect.poll(() => paneCount(page)).toBe(2);

    // Reset all (confirmed) restores every default.
    await answerDialogs(app, 0);
    await page.keyboard.press('Meta+,');
    await page.locator('.settings__section[data-section="keybindings"]').click();
    await page.getByRole('button', { name: 'Reset All Shortcuts' }).click();
    await expect.poll(() => 'keybindings' in settingsFile(home)).toBe(false);
    await expect.poll(() => accelerator(app, 'pane.splitRight')).toBe('Command+D');
  } finally {
    await vt.dispose();
  }
});

test('closing Settings while a theme card is hovered ends the preview (review #34)', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await openSettings(page, 'appearance');
    const before = await cssVar(page, '--color-surface');
    expect(before).not.toBe('#2e3440');
    const nord = page.locator('.theme-card[data-theme-id="nord"] .theme-card__button');
    await nord.hover();
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#2e3440');
    // The pointer stays on the card: no mouseleave ever reaches the grid.
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings')).toHaveCount(0);
    await expect.poll(() => cssVar(page, '--color-surface')).toBe(before);
  } finally {
    await vt.dispose();
  }
});

test('command palette runs commands, switches theme with preview and language', async () => {
  // Dark explicitly: with "follow system" the expected colours would depend on macOS's appearance.
  const vt = await launchWithWorkspace({ settings: { 'appearance.colorScheme': 'dark' } });
  try {
    const { page, home } = vt;
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.press('Shift+Meta+P');
    const palette = page.locator('.palette');
    await expect(palette).toBeVisible();
    await page.keyboard.type('split right');
    await expect(palette.locator('.palette__option[aria-selected="true"]')).toContainText(
      'Split Right',
    );
    await expect(
      palette.locator('.palette__option[aria-selected="true"] .palette__hint'),
    ).toHaveText('⌘D');
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect.poll(() => paneCount(page)).toBe(2);

    // Recently used comes first next time; commands that need a context run with it.
    await page.keyboard.press('Shift+Meta+P');
    await expect(palette.locator('.palette__group').first()).toHaveText('Recently used');
    await page.keyboard.type('clear');
    await expect(palette.locator('.palette__option[aria-selected="true"]')).toContainText('Clear');
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();

    // Theme mode: arrows preview, Escape restores, Enter chooses.
    await page.keyboard.press('Shift+Meta+P');
    await page.keyboard.type('change theme');
    await page.keyboard.press('Enter');
    await expect(page.locator('.palette__input')).toHaveAttribute('placeholder', /theme/);
    await expect(palette.locator('.palette__option[aria-selected="true"]')).toContainText(
      'vTerminal Dark',
    );
    await page.keyboard.type('dracula');
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#1e1f24');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#282a36');
    await page.keyboard.press('Escape');
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#1e1f24');
    await page.keyboard.press('Shift+Meta+P');
    await page.keyboard.type('change theme');
    await page.keyboard.press('Enter');
    await expect(page.locator('.palette__input')).toHaveAttribute('placeholder', /theme/);
    await page.keyboard.type('dracula');
    await expect(palette.locator('.palette__option[aria-selected="true"]')).toContainText(
      'Dracula',
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => settingsFile(home)['appearance.darkTheme']).toBe('dracula');

    // Language mode.
    await page.keyboard.press('Shift+Meta+P');
    await page.keyboard.type('change language');
    await page.keyboard.press('Enter');
    await expect(page.locator('.palette__input')).toHaveAttribute('placeholder', /language/);
    await page.keyboard.type('češ');
    await page.keyboard.press('Enter');
    await expect.poll(() => settingsFile(home).language).toBe('cs');
    await page.keyboard.press('Shift+Meta+P');
    await expect(page.locator('.palette__input')).toHaveAttribute('placeholder', 'Napište příkaz');
    await page.keyboard.press('Escape');
    expect(await terminalText(page)).toMatch(/[%$#] *$/m);
  } finally {
    await vt.dispose();
  }
});

test('custom theme: duplicate, edit with live preview, export, import, delete', async () => {
  const vt = await launchWithWorkspace({ settings: { 'appearance.colorScheme': 'dark' } });
  try {
    const { page, app, home } = vt;
    await openSettings(page, 'appearance');
    await answerNextMenu(app, 'duplicate');
    await page.locator('.theme-card[data-theme-id="nord"] .theme-card__more').click();
    const editor = page.locator('.theme-editor');
    await expect(editor).toBeVisible();
    await expect(editor).toHaveAttribute('data-theme-id', 'custom-nord-copy');
    const surface = editor.locator('[data-token="ui.surface"] input.text-field');
    await surface.fill('#102030');
    await surface.press('Enter');
    await expect.poll(() => cssVar(page, '--color-surface')).toBe('#102030');
    await editor.getByRole('button', { name: 'Done' }).click();
    await expect
      .poll(
        () =>
          (settingsFile(home)['appearance.customThemes'] as { ui: { surface: string } }[])[0]?.ui
            .surface,
      )
      .toBe('#102030');

    // Export through a stubbed save dialog, then import the file back as a second theme.
    const exported = join(home, 'exported.json');
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path });
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
    }, exported);
    await answerNextMenu(app, 'export');
    await page.locator('.theme-card[data-theme-id="custom-nord-copy"] .theme-card__more').click();
    await expect
      // Partly written (empty) while the export is in flight: keep polling.
      .poll(() => {
        try {
          return JSON.parse(readFileSync(exported, 'utf8')) as unknown;
        } catch {
          return null;
        }
      })
      .toMatchObject({
        vterminalTheme: 1,
        name: 'Nord copy',
      });
    await page.getByRole('button', { name: 'Import Theme…' }).click();
    await expect(page.locator('.theme-card[data-theme-id="custom-nord-copy-2"]')).toBeVisible();
    await expect(page.locator('.toast', { hasText: 'Imported “Nord copy 2”' })).toBeVisible();

    // Delete (confirmed) removes it.
    await answerDialogs(app, 0);
    await answerNextMenu(app, 'delete');
    await page.locator('.theme-card[data-theme-id="custom-nord-copy-2"] .theme-card__more').click();
    await expect(page.locator('.theme-card[data-theme-id="custom-nord-copy-2"]')).toHaveCount(0);
    expect((settingsFile(home)['appearance.customThemes'] as unknown[]).length).toBe(1);
  } finally {
    await vt.dispose();
  }
});

test('privacy panel shows live memory of the app and the session service; Help menu opens it', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('help.privacy');
      (item?.click as (() => void) | undefined)?.();
    });
    await expect(page.locator('.privacy')).toBeVisible();
    await expect(page.locator('.memory-table tr[data-process-kind="app"]')).toBeVisible();
    await expect(page.locator('.memory-table tr[data-process-kind="daemon"]')).toBeVisible();
    await expect(page.locator('.memory-table tfoot')).toContainText('MB');
  } finally {
    await vt.dispose();
  }
});

test('updates: Settings › General shows the version and the toggle; a development build never checks', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app, home } = vt;
    await openSettings(page, 'general');
    const panel = page.locator('.info-panel[data-update-state]');
    await expect(panel).toHaveAttribute('data-update-state', 'unavailable');
    const version = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
    await expect(panel).toContainText(version);
    await expect(panel).toContainText('only available in the installed vTerminal');
    // No check button where nothing can be checked.
    await expect(panel.locator('button')).toHaveCount(0);
    await row(page, 'updates.automatic').getByRole('switch').click();
    await expect.poll(() => settingsFile(home)['updates.automatic']).toBe(false);
    await page.keyboard.press('Escape');
    // App menu › Check for Updates… says why nothing happens; "Restart to Update" is not offered.
    const items = await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu();
      const check = menu?.getMenuItemById('app.checkForUpdates');
      (check?.click as (() => void) | undefined)?.();
      return [check?.label, menu?.getMenuItemById('app.restartToUpdate')?.label ?? null];
    });
    expect(items).toEqual(['Check for Updates…', null]);
    await expect(page.locator('[data-toast-key="notices.updateDevelopment"]')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('settings and the command palette work without any workspace', async () => {
  const vt = await launchApp({ settings: { 'appearance.colorScheme': 'dark' } });
  try {
    const { page, home } = vt;
    await expect(page.getByRole('heading', { name: 'No workspaces yet' })).toBeVisible();
    await page.keyboard.press('Meta+,');
    const settings = page.locator('.settings-sheet .settings');
    await expect(settings).toBeVisible();
    await settings.getByRole('searchbox').fill('wrap long lines');
    await settings.getByRole('switch', { name: 'Wrap long lines' }).click();
    await expect.poll(() => settingsFile(home)['editor.wordWrap']).toBe(true);
    await page.getByRole('button', { name: 'Close Settings' }).click();
    await expect(settings).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'No workspaces yet' })).toBeVisible();

    // The palette too: commands that need a workspace are listed but unavailable.
    await page.keyboard.press('Shift+Meta+P');
    const palette = page.locator('.palette');
    await expect(palette).toBeVisible();
    await page.keyboard.type('new terminal tab');
    const selected = palette.locator('.palette__option[aria-selected="true"]');
    await expect(selected).toContainText('New Terminal Tab');
    await expect(selected).toContainText('Not available here');
    await expect(selected).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+Meta+P');
    await page.keyboard.type('settings');
    await page.keyboard.press('Enter');
    await expect(settings).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('legibility: no visible interface text under 12 px at Small and none under 4.5:1 in both themes', async () => {
  for (const [scheme, size] of [
    ['dark', 13],
    ['light', 13],
    ['light', 12],
  ] as const) {
    const vt = await launchWithWorkspace({
      settings: { 'appearance.colorScheme': scheme, 'appearance.uiFontSize': size },
    });
    try {
      const { page } = vt;
      if (size === 13)
        expect(await page.evaluate(() => getComputedStyle(document.body).fontSize)).toBe('13px');
      const scan = (): Promise<string[]> =>
        page.evaluate(() => {
          // Any CSS colour (also color-mix results, "color(srgb …)") to rgba, via a 1×1 canvas.
          const pixel = document
            .createElement('canvas')
            .getContext('2d', { willReadFrequently: true });
          if (!pixel) throw new Error('no canvas');
          const parse = (c: string): number[] => {
            pixel.clearRect(0, 0, 1, 1);
            pixel.fillStyle = '#000';
            pixel.fillStyle = c;
            pixel.fillRect(0, 0, 1, 1);
            const d = pixel.getImageData(0, 0, 1, 1).data;
            return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, (d[3] ?? 0) / 255];
          };
          const over = (top: number[], bot: number[]): number[] =>
            [0, 1, 2]
              .map((i) => (top[i] ?? 0) * (top[3] ?? 0) + (bot[i] ?? 0) * (1 - (top[3] ?? 0)))
              .concat([1]);
          const lum = (c: number[]): number => {
            const f = (v: number): number => {
              const x = v / 255;
              return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * f(c[0] ?? 0) + 0.7152 * f(c[1] ?? 0) + 0.0722 * f(c[2] ?? 0);
          };
          const found: string[] = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const el = n.parentElement;
            if (!n.textContent?.trim() || !el || el.closest('.xterm, .visually-hidden')) continue;
            const style = getComputedStyle(el);
            if (!el.getBoundingClientRect().width) continue;
            let bg = [255, 255, 255, 1];
            const chain: number[][] = [];
            for (let e: Element | null = el; e; e = e.parentElement) {
              const c = parse(getComputedStyle(e).backgroundColor);
              if ((c[3] ?? 0) > 0) chain.push(c);
              if (c[3] === 1) break;
            }
            for (const c of chain.reverse()) bg = over(c, bg);
            const fg = over(parse(style.color), bg);
            const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
            const label = `${String(el.className).split(' ')[0]} "${n.textContent.trim().slice(0, 12)}"`;
            if (parseFloat(style.fontSize) < 12) found.push(`${label}: ${style.fontSize}`);
            if (ratio < 4.5) found.push(`${label}: contrast ${ratio.toFixed(2)}`);
          }
          return found;
        });
      expect(await scan(), `${scheme} at interface size ${size}`).toEqual([]);
      // The Settings sheet: its side panel and cards are surfaces of their own.
      await page.keyboard.press('Meta+,');
      await expect(page.locator('.settings-sheet .setting-row').first()).toBeVisible();
      expect(await scan(), `Settings, ${scheme} at interface size ${size}`).toEqual([]);
    } finally {
      await vt.dispose();
    }
  }
});
