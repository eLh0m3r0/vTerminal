/**
 * Regressions of the final acceptance pass. Q5 lives in
 * persistence.spec.ts (recovered sessions after a damaged state.json).
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, terminalText, waitForPrompt } from './helpers/app';
import { launchExplorer } from './helpers/explorer';

/**
 * Holds back the renderer chunks whose URL contains one of `names` by `ms` (test-only, in the
 * app under test): the slow-disk case of a lazily loaded input.
 */
async function delayChunks(
  app: ElectronApplication,
  names: readonly string[],
  ms: number,
): Promise<void> {
  await app.evaluate(
    ({ session }, { names: list, ms: wait }) => {
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['app://*/*'] },
        (details, done) => {
          if (list.some((name) => details.url.includes(`/${name}-`)))
            setTimeout(() => {
              done({});
            }, wait);
          else done({});
        },
      );
    },
    { names, ms },
  );
}

test('Q1: ⌘P, a name and ↩ at once open that file (results and file list are awaited)', async () => {
  const files: Record<string, string> = { 'notes/zebra-plan.md': '# Zebra\n' };
  for (let index = 0; index < 400; index += 1) files[`src/module-${index}.ts`] = '';
  const vt = await launchExplorer(files);
  try {
    const { page } = vt;
    // No waiting between the keys: the list is still loading and ranking is deferred.
    await page.keyboard.press('Meta+P');
    await page.keyboard.type('zebra');
    await page.keyboard.press('Enter');
    await expect(page.locator('.pane-header', { hasText: 'zebra-plan.md' })).toBeVisible();
    await expect(page.locator('.cm-content')).toContainText('Zebra');
  } finally {
    await vt.dispose();
  }
});

test('Q2: keys typed while a lazily loaded input is on its way are kept', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page } = vt;
    await delayChunks(app, ['SearchView', 'CommandPalette'], 700);
    // ⇧⌘F, typed at once: the query arrives in the search field, nothing in the terminal.
    await page.keyboard.press('Shift+Meta+F');
    await page.keyboard.type('needle');
    const search = page.locator('.search-view__input');
    await expect(search).toHaveValue('needle');
    await expect(search).toBeFocused();
    expect(await terminalText(page)).not.toContain('needle');
    // The command palette (its chunk held back too), typed at once from the terminal.
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.press('Shift+Meta+P');
    await page.keyboard.type('zoom in');
    await expect(page.locator('.palette input')).toHaveValue(/zoom in$/);
    await page.keyboard.press('Escape');
  } finally {
    await vt.dispose();
  }
});

/** The active pane lies fully inside the visible part of the pane area. */
async function activePaneVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const scroller = document.querySelector('.pane-area__scroller');
    const pane = document.querySelector('.pane[data-active="true"]');
    if (!scroller || !pane) return false;
    const outer = scroller.getBoundingClientRect();
    const inner = pane.getBoundingClientRect();
    return (
      inner.left >= outer.left - 1 &&
      inner.right <= outer.right + 1 &&
      inner.top >= outer.top - 1 &&
      inner.bottom <= outer.bottom + 1
    );
  });
}

test('Q3: ⌘D obeys the no-room rule; the active pane is always scrolled into view', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page } = vt;
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1440);
    // Splits while both halves keep 320 px; then a notice instead of an off-screen pane.
    let panes = 1;
    for (;;) {
      await page.keyboard.press('Meta+D');
      await page.waitForTimeout(150);
      const now = await page.locator('.pane').count();
      if (now === panes) break;
      panes = now;
      await waitForPrompt(page, panes - 1);
    }
    expect(panes).toBeGreaterThanOrEqual(2);
    const notice = page.locator('.toast', { hasText: 'No room for another pane' });
    await expect(notice).toBeVisible();
    await expect(page.locator('.pane-area__shadow')).toHaveCount(0);
    // "Split Anyway": the pane area scrolls, the new pane is fully in view, the hidden edge
    // has a shadow and a button.
    const overflowing = (): Promise<boolean> =>
      page
        .locator('.pane-area__scroller')
        .evaluate((area) => area.scrollWidth > area.clientWidth + 1);
    while (!(await overflowing())) {
      await notice.last().getByRole('button', { name: 'Split Anyway' }).click();
      panes += 1;
      await expect(page.locator('.pane')).toHaveCount(panes);
      await waitForPrompt(page, panes - 1);
      if (!(await overflowing())) await page.keyboard.press('Meta+D');
    }
    await expect.poll(() => activePaneVisible(page)).toBe(true);
    await expect(page.locator('.pane-area__shadow--left')).toBeVisible();
    await expect(page.locator('.pane-area__more--left')).toBeVisible();
    // Keyboard focus moves bring their pane into view too, all the way to the first.
    for (let index = 0; index < panes; index += 1) await page.keyboard.press('Alt+Meta+ArrowLeft');
    await expect.poll(() => activePaneVisible(page)).toBe(true);
    await expect(page.locator('.pane').first()).toHaveAttribute('data-active', 'true');
    await expect(page.locator('.pane-area__shadow--right')).toBeVisible();
    // A smaller window keeps the active pane in view.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(900, 700);
    });
    await expect.poll(() => activePaneVisible(page)).toBe(true);
  } finally {
    await vt.dispose();
  }
});

test('Q4: tab titles settle after a burst of new tabs and tell plain shells apart', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    for (let index = 0; index < 12; index += 1) await page.keyboard.press('Meta+T');
    await expect(page.locator('.tab')).toHaveCount(13);
    await waitForPrompt(page);
    const titles = (): Promise<string[]> => page.locator('.tab .tab__title').allInnerTexts();
    // Every title settles to the folder (never the pty helper, a full shell path or "/"), and
    // the plain shells are numbered: project, project · 2, …
    await expect
      .poll(titles, { timeout: 8_000 })
      .toEqual(['project', ...Array.from({ length: 12 }, (_, index) => `project · ${index + 2}`)]);
    const sidebar = await page.locator('.sidebar-tab__title').allInnerTexts();
    expect(new Set(sidebar).size).toBe(13);
  } finally {
    await vt.dispose();
  }
});
