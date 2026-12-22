/**
 * The redesign (docs/DESIGN.md): the action bar, the Settings sheet as an app-level modal, the
 * tab bar's overflow, and the surface hierarchy as the window paints it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { answerNextMenu, launchApp, launchWithWorkspace, paneCount } from './helpers/app';

const settingsFile = (home: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as Record<string, unknown>;

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Settings' });

async function windowSize(app: ElectronApplication, page: Page, width: number, height: number) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

test('the action bar runs its commands, shows their shortcuts and can be hidden', async () => {
  const vt = await launchWithWorkspace({ settings: { 'appearance.colorScheme': 'dark' } });
  try {
    const { page, home } = vt;
    const bar = page.getByRole('toolbar', { name: 'App actions' });
    const button = (name: string) => bar.getByRole('button', { name, exact: true });
    await expect(button('Settings…')).toHaveAttribute('title', 'Settings… (⌘,)');
    await expect(button('Command Palette…')).toHaveAttribute('title', 'Command Palette… (⇧⌘P)');
    await expect(button('Go to File…')).toHaveAttribute('title', 'Go to File… (⌘P)');

    await button('Settings…').click();
    await expect(sheet(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);

    await button('Command Palette…').click();
    await expect(page.getByRole('combobox', { name: 'Command palette' })).toBeFocused();
    await page.keyboard.press('Escape');
    await button('Go to File…').click();
    await expect(page.getByRole('combobox', { name: 'Quick open' })).toBeFocused();
    await page.keyboard.press('Escape');

    // Light/dark: the theme flips and the choice is saved.
    await button('Switch Between Light and Dark').click();
    await expect.poll(() => settingsFile(home)['appearance.colorScheme']).toBe('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // Keyboard: the bar's buttons are reachable with Tab like any other control.
    await button('Settings…').focus();
    await page.keyboard.press('Enter');
    await expect(sheet(page)).toBeVisible();
    await page.keyboard.press('Escape');

    // Hidden for minimalists (Settings › Appearance › Layout).
    await page.evaluate(() =>
      (
        window as unknown as { vterm: { settings: { set: (k: string, v: unknown) => unknown } } }
      ).vterm.settings.set('appearance.actionBar', false),
    );
    await expect(bar).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('the narrowest sidebar at a large interface size still shows every action', async () => {
  const vt = await launchWithWorkspace({ settings: { 'appearance.uiFontSize': 20 } });
  try {
    const { page } = vt;
    const resizer = page.getByRole('separator', { name: 'Resize sidebar' }).first();
    await resizer.focus();
    for (let step = 0; step < 30; step++) await page.keyboard.press('ArrowLeft');
    const bar = page.getByRole('toolbar', { name: 'App actions' });
    for (const command of [
      'app.openSettings',
      'palette.commands',
      'search.quickOpen',
      'search.inWorkspace',
      'savedCommands.menu',
      'view.toggleColorScheme',
    ])
      await expect(bar.locator(`[data-action="${command}"]`)).toBeVisible();
    await expect(bar.getByRole('button', { name: 'More actions' })).toHaveCount(0);
    // Nothing spills out of the sidebar.
    const overflow = await bar.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await vt.dispose();
  }
});

test('Settings are a modal sheet: no tab, shortcuts stay off behind it, Esc steps back', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    const terminal = page.locator('[data-terminal] .xterm-helper-textarea').first();
    await terminal.focus();
    await page.keyboard.press('Meta+,');
    await expect(sheet(page)).toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('.tab')).toHaveCount(1);
    await expect(page.locator('.settings__search-input')).toBeFocused();

    // App shortcuts and menu commands do not act on the window behind it.
    await page.keyboard.press('Meta+T');
    await page.keyboard.press('Meta+D');
    await expect(page.locator('.tab')).toHaveCount(1);
    expect(await paneCount(page)).toBe(1);

    // Tab stays inside the sheet.
    for (let i = 0; i < 40; i += 1) await page.keyboard.press('Tab');
    expect(await sheet(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);

    // A field being edited takes the first Escape; the second one closes the sheet.
    await page.locator('.settings__section[data-section="terminal"]').click();
    const field = page.locator('[data-setting="terminal.shell"] input');
    await field.fill('/bin/zsh-not-saved');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toBeVisible();
    await expect(field).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    // Focus is back where it was.
    await expect(terminal).toBeFocused();

    // The app menu and the palette open it too; a deep link moves an open sheet.
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('app.openSettings');
      (item?.click as (() => void) | undefined)?.();
    });
    await expect(sheet(page)).toBeVisible();
    await page.getByRole('button', { name: 'Close Settings' }).click();
    await expect(sheet(page)).toHaveCount(0);
    await page.keyboard.press('Shift+Meta+P');
    await page.keyboard.type('keyboard shortcuts');
    await page.keyboard.press('Enter');
    await expect(sheet(page)).toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('.settings')).toHaveAttribute('data-settings-section', 'keybindings');
  } finally {
    await vt.dispose();
  }
});

test('the Settings sheet fits the minimum window and scrolls inside', async () => {
  const vt = await launchApp();
  try {
    const { page, app } = vt;
    // The minimum window (MIN_WINDOW in src/main/windowBounds.ts).
    await windowSize(app, page, 720, 420);
    await page.keyboard.press('Meta+,');
    await page.locator('.settings__section[data-section="appearance"]').click();
    const box = await sheet(page).boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(720);
    expect(box.y + box.height).toBeLessThanOrEqual(420);
    const content = page.locator('.settings__content');
    const scrollable = await content.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(scrollable).toBe(true);
    await expect(page.getByRole('button', { name: 'Close Settings' })).toBeInViewport();
  } finally {
    await vt.dispose();
  }
});

test('many tabs: the active one stays in view and "All tabs" lists every tab', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await windowSize(app, page, 1100, 700);
    for (let i = 0; i < 11; i += 1) await page.keyboard.press('Meta+T');
    await expect(page.locator('.tab')).toHaveCount(12);
    await expect(page.locator('.tab--active')).toBeInViewport();
    const list = page.getByRole('button', { name: 'All tabs (12)' });
    await expect(list).toBeVisible();
    const first = await page.locator('.tab').first().getAttribute('data-tab-id');
    await answerNextMenu(app, `custom:${first ?? ''}`);
    await list.click();
    await expect(page.locator('.tab').first()).toHaveClass(/tab--active/);
    await expect(page.locator('.tab').first()).toBeInViewport();
    // Inactive tabs are separated; the active one is filled in the content's tone.
    const background = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
    const paneHeader = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.background = 'var(--color-pane-header)';
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    await expect.poll(() => background('.tab--active')).toBe(paneHeader);
    expect(
      await page
        .locator('.tab:not(.tab--active)')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundImage),
    ).toContain('linear-gradient');
  } finally {
    await vt.dispose();
  }
});

test('the side panels sit a step below the work area in dark and light', async () => {
  for (const scheme of ['dark', 'light'] as const) {
    const vt = await launchWithWorkspace({ settings: { 'appearance.colorScheme': scheme } });
    try {
      const { page } = vt;
      await page.keyboard.press('Alt+Meta+B');
      await expect(page.locator('.right-sidebar')).toBeVisible();
      const tones = await page.evaluate(() => {
        const luminance = (el: Element | null): number => {
          const [r = 0, g = 0, b = 0] = (el ? getComputedStyle(el).backgroundColor : '')
            .match(/\d+(\.\d+)?/g)
            ?.map(Number) ?? [0, 0, 0];
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        return {
          sidebar: luminance(document.querySelector('.sidebar--left')),
          explorer: luminance(document.querySelector('.right-sidebar')),
          work: luminance(document.querySelector('.pane')),
          bar: luminance(document.querySelector('.tab-bar')),
        };
      });
      expect(tones.sidebar).toBeLessThan(tones.work);
      expect(tones.explorer).toBe(tones.sidebar);
      expect(tones.bar).toBeGreaterThanOrEqual(tones.sidebar);
      expect(tones.bar).toBeLessThan(tones.work);
    } finally {
      await vt.dispose();
    }
  }
});
