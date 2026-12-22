import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { homeLayout } from '@shared/protocol/paths';
import { expect, test } from './helpers/test';
import { answerNextMenu, launchApp } from './helpers/app';
import {
  dragFiles,
  launchExplorer,
  openExplorer,
  row,
  stageFiles,
  visibleRows,
} from './helpers/explorer';

const FILES = {
  'src/main.ts': 'main',
  'src/lib/util.ts': 'util',
  'src/lib/deep/x.ts': 'x',
  'docs/guide.md': '# guide',
  '.env': 'A=1',
  'README.md': '# readme',
  'file10.txt': '',
  'file9.txt': '',
};

test('tree: lazy folders, sorting, keyboard navigation, type-ahead, multi-select, persisted expansion', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project, tree } = vt;
    await expect
      .poll(() => visibleRows(page))
      .toEqual(['docs', 'src', '.env', 'file9.txt', 'file10.txt', 'README.md']);
    // Click a folder: it opens (lazily loaded) and is selected.
    await row(page, join(project, 'src')).click();
    await expect
      .poll(() => visibleRows(page))
      .toEqual([
        'docs',
        'src',
        '  lib',
        '  main.ts',
        '.env',
        'file9.txt',
        'file10.txt',
        'README.md',
      ]);
    await expect(row(page, join(project, 'src'))).toHaveAttribute('aria-expanded', 'true');
    // Keyboard: ↓ to lib, → opens it, → moves into it, ← back to lib, ← closes it.
    await tree.focus();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, join(project, 'src', 'lib'))).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(row(page, join(project, 'src', 'lib', 'util.ts'))).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(row(page, join(project, 'src', 'lib', 'deep'))).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('ArrowLeft');
    await expect(row(page, join(project, 'src', 'lib'))).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');
    await expect(row(page, join(project, 'src', 'lib', 'util.ts'))).toHaveCount(0);
    // Type-ahead jumps by name; End/Home go to the ends.
    await page.keyboard.type('rea');
    await expect(row(page, join(project, 'README.md'))).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Home');
    await expect(row(page, join(project, 'docs'))).toHaveAttribute('aria-selected', 'true');
    // ⇧↓ extends the selection; ⌘-click toggles one more.
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await expect(tree.locator('.explorer-row[aria-selected="true"]')).toHaveCount(3);
    await row(page, join(project, 'README.md')).click({ modifiers: ['Meta'] });
    await expect(tree.locator('.explorer-row[aria-selected="true"]')).toHaveCount(4);
    // ⇧-click selects the range from the last clicked row (README.md) to file9.txt.
    await row(page, join(project, 'file9.txt')).click({ modifiers: ['Shift'] });
    await expect(tree.locator('.explorer-row[aria-selected="true"]')).toHaveCount(3);
    // Expansion survives a restart.
    await row(page, join(project, 'docs')).click();
    await expect(row(page, join(project, 'docs', 'guide.md'))).toBeVisible();
    // The expansion is saved (debounced in the renderer, then in main): wait until it is on disk.
    const state = homeLayout(vt.home).stateFile;
    await expect
      .poll(() => (existsSync(state) ? readFileSync(state, 'utf8') : ''), { timeout: 15_000 })
      .toContain(JSON.stringify(join(project, 'docs')));
    await vt.quit();
    const again = await launchApp({ home: vt.home });
    try {
      await openExplorer(again.page);
      await expect.poll(() => visibleRows(again.page)).toContain('  guide.md');
      await expect.poll(() => visibleRows(again.page)).toContain('  main.ts');
    } finally {
      await again.quit();
    }
  } finally {
    await vt.dispose();
  }
});

test('tree: filter, hidden files toggle, sort by date, empty folder state', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project } = vt;
    await expect(row(page, join(project, '.env'))).toBeVisible();
    await page.locator('.right-sidebar').click({ position: { x: 5, y: 120 } });
    await vt.tree.focus();
    await page.keyboard.press('Shift+Meta+.');
    await expect(row(page, join(project, '.env'))).toHaveCount(0);
    await page.keyboard.press('Shift+Meta+.');
    await expect(row(page, join(project, '.env'))).toBeVisible();

    // The filter searches loaded folders and opens the way to matches.
    await row(page, join(project, 'src')).click();
    await row(page, join(project, 'src', 'lib')).click();
    await page.keyboard.press('Alt+Meta+F');
    await expect(page.locator('.explorer-filter__input')).toBeFocused();
    await page.keyboard.type('util');
    await expect.poll(() => visibleRows(page)).toEqual(['src', '  lib', '    util.ts']);
    await page.keyboard.type('zzz');
    await expect(page.locator('.explorer-empty')).toContainText('utilzzz');
    await page.keyboard.press('Escape');
    await expect(page.locator('.explorer-filter__input')).toHaveValue('');

    // Sort by modification date (newest first, folders among files) through the sort menu.
    const future = new Date(Date.now() + 60_000);
    utimesSync(join(project, 'file9.txt'), future, future);
    await answerNextMenu(vt.app, 'sort:modified');
    await page.getByRole('button', { name: 'Sort By' }).click();
    await expect.poll(async () => (await visibleRows(page))[0]).toBe('file9.txt');
  } finally {
    await vt.dispose();
  }
  const empty = await launchExplorer({});
  try {
    await expect(empty.page.locator('.explorer-empty')).toContainText('This folder is empty.');
    await empty.page.locator('.explorer-empty').getByRole('button', { name: 'New File' }).click();
    await expect(empty.page.locator('.explorer-name__input')).toBeFocused();
  } finally {
    await empty.dispose();
  }
});

test('tree: sorted by Date Added under date groups, an old file moved in comes first', async () => {
  const vt = await launchExplorer({ 'docs/guide.md': '# guide', 'a.txt': 'a', 'b.txt': 'b' });
  try {
    const { page, project, tree, home } = vt;
    const headers = page.locator('.explorer-tree .explorer-group');
    await expect(headers).toHaveCount(0);
    await answerNextMenu(vt.app, 'sort:added');
    await page.getByRole('button', { name: 'Sort By' }).click();
    await expect(headers).toHaveText(['Today']);
    await expect.poll(async () => (await visibleRows(page)).length).toBe(3);

    // Moved into the folder now, last changed in 2020: newest by Date Added.
    const outside = join(home, 'moved-in.txt');
    const old = new Date('2020-05-05T12:00:00Z');
    writeFileSync(outside, 'old');
    utimesSync(outside, old, old);
    renameSync(outside, join(project, 'moved-in.txt'));
    await expect.poll(async () => (await visibleRows(page))[0]).toBe('moved-in.txt');
    await expect(headers).toHaveText(['Today']);

    // The header is no row: the keyboard passes it and a click on it only clears the selection.
    await tree.focus();
    await page.keyboard.press('Home');
    await expect(row(page, join(project, 'moved-in.txt'))).toHaveAttribute('aria-selected', 'true');
    await expect(row(page, join(project, 'moved-in.txt'))).toHaveAttribute('aria-posinset', '1');
    await expect(row(page, join(project, 'moved-in.txt'))).toHaveAttribute('aria-setsize', '4');
    await headers.first().click();
    await expect(tree.locator('.explorer-row[aria-selected="true"]')).toHaveCount(0);

    // A drop on the header goes to the root.
    const dropped = join(home, 'dropped.txt');
    writeFileSync(dropped, 'x');
    await stageFiles(page, [dropped]);
    await dragFiles(page, headers.first());
    await expect(row(page, join(project, 'dropped.txt'))).toBeVisible();

    // By modification date the same file stands under its year.
    await answerNextMenu(vt.app, 'sort:modified');
    await page.getByRole('button', { name: 'Sort By' }).click();
    await expect(headers).toHaveText(['Today', '2020']);
    await expect.poll(async () => (await visibleRows(page)).at(-1)).toBe('moved-in.txt');

    // Every tool fits the header at the sidebar's narrowest.
    const resizer = page.locator('.right-sidebar .sidebar-resizer');
    const box = await resizer.boundingBox();
    if (!box) throw new Error('no resizer');
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 600, box.y + 200, { steps: 5 });
    await page.mouse.up();
    const fits = await page.locator('.right-sidebar').evaluate((sidebar) => {
      const outer = sidebar.getBoundingClientRect();
      const tools = [...sidebar.querySelectorAll('.explorer-tool')].map((tool) =>
        tool.getBoundingClientRect(),
      );
      return {
        width: outer.width,
        count: tools.length,
        inside: tools.every((tool) => tool.left >= outer.left && tool.right <= outer.right),
      };
    });
    expect(fits).toEqual({ width: 205, count: 7, inside: true });

    // The groups move on by themselves at midnight, and on focus after a day asleep.
    const today = new Date();
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
    const refocus = (): Promise<boolean> =>
      page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.clock.install({ time: midnight - 60_000 });
    await refocus();
    await expect(headers).toHaveText(['Today', '2020']);
    await page.clock.runFor(61_000);
    await expect(headers).toHaveText(['Yesterday', '2020']);
    await page.clock.setSystemTime(midnight + 40 * 3_600_000);
    await refocus();
    await expect(headers).toHaveText(['Previous 7 Days', '2020']);
  } finally {
    await vt.dispose();
  }
});

test('tree: external changes appear live, the root vanishing and returning is reported', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project } = vt;
    await row(page, join(project, 'src')).click();
    await expect(row(page, join(project, 'src', 'main.ts'))).toBeVisible();
    writeFileSync(join(project, 'src', 'added-outside.ts'), 'x');
    await expect(row(page, join(project, 'src', 'added-outside.ts'))).toBeVisible();
    rmSync(join(project, 'src', 'main.ts'));
    await expect(row(page, join(project, 'src', 'main.ts'))).toHaveCount(0);
    mkdirSync(join(project, 'new-dir'));
    await expect(row(page, join(project, 'new-dir'))).toBeVisible();

    // Renaming the workspace folder away is detected, with the new location offered.
    renameSync(project, join(vt.home, 'renamed'));
    const banner = page.locator('.explorer-banner');
    await expect(banner).toContainText('renamed or moved');
    await expect(banner).toContainText('renamed');
    renameSync(join(vt.home, 'renamed'), project);
    await expect(banner).toHaveCount(0);
    await expect(row(page, join(project, 'src'))).toBeVisible();
    // Deleted: banner with Locate / Close.
    rmSync(project, { recursive: true });
    await expect(banner).toContainText('no longer exists');
    await expect(banner.getByRole('button', { name: 'Locate…' })).toBeVisible();
    mkdirSync(project);
    writeFileSync(join(project, 'back.txt'), '');
    await expect(row(page, join(project, 'back.txt'))).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('tree: symlinks — badge and target, folders expand, cycles and broken links do not', async () => {
  const vt = await launchExplorer(
    { 'real/inside.txt': 'x', 'file.txt': 'f' },
    { waitForPrompt: false },
  );
  try {
    const { page, project, home } = vt;
    mkdirSync(join(home, 'outside'));
    writeFileSync(join(home, 'outside', 'far.txt'), '');
    symlinkSync('real', join(project, 'link-dir'));
    symlinkSync('missing', join(project, 'broken'));
    symlinkSync('.', join(project, 'loop'));
    symlinkSync(join(home, 'outside'), join(project, 'elsewhere'));
    await page.locator('[aria-label="Refresh"]').click();
    const linkDir = row(page, join(project, 'link-dir'));
    await expect(linkDir).toHaveAttribute('title', /Symbolic link to real/);
    await linkDir.click();
    await expect(row(page, join(project, 'link-dir', 'inside.txt'))).toBeVisible();
    const broken = row(page, join(project, 'broken'));
    await expect(broken).toHaveAttribute('title', /Broken link: missing does not exist/);
    await expect(broken).toHaveClass(/explorer-row--broken/);
    const loop = row(page, join(project, 'loop'));
    await expect(loop).toHaveAttribute('title', /endless loop/);
    await expect(loop).not.toHaveAttribute('aria-expanded');
    await loop.click();
    await expect(row(page, join(project, 'loop', 'file.txt'))).toHaveCount(0);
    const elsewhere = row(page, join(project, 'elsewhere'));
    await expect(elsewhere).toHaveAttribute('title', /outside the workspace/);
    await elsewhere.click();
    await expect(row(page, join(project, 'elsewhere', 'far.txt'))).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('tree: a 10 000-entry folder opens fast and scrolls virtualised', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 10_000; i += 1) files[`big/file-${String(i).padStart(5, '0')}.txt`] = '';
  const vt = await launchExplorer(files, { waitForPrompt: false });
  try {
    const { page, project, tree } = vt;
    const big = row(page, join(project, 'big'));
    await expect(big).toBeVisible();
    const elapsed = await page.evaluate(
      async (path) => {
        const element = document.querySelector<HTMLElement>(`.explorer-row[data-path="${path}"]`);
        const started = performance.now();
        element?.click();
        for (;;) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (document.querySelector('.explorer-row[data-path$="file-00000.txt"]'))
            return performance.now() - started;
        }
      },
      join(project, 'big'),
    );
    console.info(`[perf] expand 10 000-entry folder → first paint: ${elapsed.toFixed(0)} ms`);
    expect(elapsed).toBeLessThan(400);
    // Only a window of rows is in the DOM.
    expect(await tree.locator('.explorer-row').count()).toBeLessThan(120);
    await tree.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(row(page, join(project, 'big', 'file-09999.txt'))).toBeVisible();
  } finally {
    await vt.dispose();
  }
});
