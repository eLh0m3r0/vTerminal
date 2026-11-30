/**
 * Narrow-pane sweep (UX review 2, B2/B3/B5/B6): renders every pane item type at a set of pane
 * widths and checks the geometry of its controls — nothing clipped by the pane, no two controls
 * on top of each other, no label broken into one word (or letter) per line — and takes a
 * screenshot of the pane at each width.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { menuCommand } from './app';
import { quickOpen } from './editor';
import { writeTree } from './explorer';
import { pdf, png } from './fixtures';

export const SWEEP_WIDTHS = [280, 400, 640] as const;

const LONG_LINE =
  'export const description = "A deliberately long line that is much wider than a narrow pane";';

export const SWEEP_FILES: Readonly<Record<string, string | null>> = {
  'README.md': [
    '# Release notes for the quarterly dashboard',
    '',
    'Some **bold** text, `inline code` and a [link](https://example.com/docs) in a paragraph',
    'that is long enough to wrap several times in a narrow pane.',
    '',
    '| Column | Another column | Third |',
    '|---|---|---|',
    '| a | b | c |',
    '',
    '```ts',
    'const veryLongIdentifierName = computeSomethingWithAVeryLongFunctionName(argument);',
    '```',
    '',
    '- [x] done',
    '- [ ] open',
    '',
  ].join('\n'),
  'src/app.ts': `${LONG_LINE}\nexport const a = 1;\n`,
  'src/render-component-with-a-long-name.tsx': 'export const b = 2;\n',
  'src/styles.css': 'body { margin: 0; }\n',
  'src/index.ts': 'export * from "./app";\n',
  'src/util.ts': 'export const u = 1;\n',
  'src/types.ts': 'export type T = 1;\n',
  'notes.txt': 'notes\n',
};

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

/** The project of the sweep: text, markdown, an image, a PDF and a git change to diff. */
export function writeSweepProject(project: string): void {
  writeTree(project, SWEEP_FILES);
  writeFileSync(join(project, 'picture.png'), png(640, 400));
  writeFileSync(join(project, 'manual.pdf'), pdf(['Page one', 'Page two', 'Page three']));
  git(project, 'init', '-q');
  git(project, 'add', '.');
  git(project, 'commit', '-q', '-m', 'init');
  writeFileSync(
    join(project, 'src', 'app.ts'),
    `${LONG_LINE}\nexport const a = 2;\nexport const c = 3;\n`,
  );
}

/** A wide window with the workspaces sidebar as a rail and no explorer: room for two panes. */
export async function prepareWindow(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 860);
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1440);
  if (await page.locator('.sidebar--left').isVisible()) await page.keyboard.press('Meta+B');
  await expect(page.locator('.sidebar--rail')).toBeVisible();
}

/** Drags the tab's (single) row divider so that `pane` becomes `width` px wide. */
export async function setPaneWidth(page: Page, pane: Locator, width: number): Promise<void> {
  const widthNow = async (): Promise<number> => Math.round((await pane.boundingBox())?.width ?? 0);
  // On a loaded machine a drag can lose pointer events: it is repeated (at most three times).
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const divider = page.locator('.pane-area .divider--row').first();
    const handle = await divider.boundingBox();
    const box = await pane.boundingBox();
    if (!handle || !box) throw new Error('layout not rendered');
    const paneIsLeft = box.x < handle.x;
    const y = handle.y + handle.height / 2;
    // The divider follows the pointer: move it by the width the pane is short of (frames and the
    // gap between them are part of the pane's box, so no area arithmetic is needed).
    const start = handle.x + handle.width / 2;
    const target = start + (paneIsLeft ? width - box.width : box.width - width);
    await page.mouse.move(start, y);
    await page.mouse.down();
    await page.mouse.move(target, y, { steps: 6 });
    await page.mouse.up();
    const reached = await expect
      .poll(widthNow, { timeout: 3_000 })
      .toBeGreaterThanOrEqual(width - 2)
      .then(() => true)
      .catch(() => false);
    if (reached && Math.abs((await widthNow()) - width) <= 2) return;
  }
  await expect.poll(widthNow).toBeGreaterThanOrEqual(width - 2);
  await expect.poll(widthNow).toBeLessThanOrEqual(width + 2);
}

export interface Problem {
  readonly kind: 'clipped' | 'overlap' | 'wrapped';
  readonly what: string;
}

/**
 * Geometry problems of the controls in `pane`: a control sticking out of the pane (or out of a
 * container that clips without scrolling), two controls overlapping, or a short label wrapped
 * onto more than two lines.
 */
export async function paneProblems(pane: Locator): Promise<Problem[]> {
  return pane.evaluate((root) => {
    const problems: { kind: 'clipped' | 'overlap' | 'wrapped'; what: string }[] = [];
    const describe = (element: Element): string => {
      const label = element.getAttribute('aria-label') ?? element.textContent.trim().slice(0, 30);
      return `${element.tagName.toLowerCase()}.${[...element.classList].join('.')} "${label}"`;
    };
    // Terminal and editor internals (xterm's helper textarea, CodeMirror lines) and links in
    // rendered markdown are content, not controls.
    const ignored = '.xterm, .cm-scroller, .markdown, .pdf-view__pages, .search-results';
    const controls = [
      ...root.querySelectorAll<HTMLElement>(
        'button, input:not([type="hidden"]), select, textarea, [role="tab"], [role="button"]',
      ),
    ].filter((element) => {
      if (element.closest(ignored)) return false;
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
        return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const paneRect = root.getBoundingClientRect();
    const clipOf = (element: HTMLElement): { rect: DOMRect; scrolls: boolean } => {
      for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.overflowX !== 'visible')
          return {
            rect: node.getBoundingClientRect(),
            scrolls: style.overflowX === 'auto' || style.overflowX === 'scroll',
          };
      }
      return { rect: paneRect, scrolls: false };
    };
    for (const element of controls) {
      const rect = element.getBoundingClientRect();
      const clip = clipOf(element);
      // A control in a scrolling strip may be scrolled out of view; elsewhere it must fit.
      if (!clip.scrolls) {
        const box = clip.rect;
        if (rect.left < box.left - 1 || rect.right > box.right + 1)
          problems.push({ kind: 'clipped', what: describe(element) });
      }
      if (rect.right > paneRect.right + 1 && !clip.scrolls)
        problems.push({ kind: 'clipped', what: `${describe(element)} (pane)` });
      const line = parseFloat(getComputedStyle(element).lineHeight) || 16;
      const text = element.textContent.trim();
      if (text.length > 1 && element.tagName !== 'TEXTAREA' && rect.height > line * 2.6)
        problems.push({ kind: 'wrapped', what: describe(element) });
    }
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i] as HTMLElement;
        const b = controls[j] as HTMLElement;
        if (a.contains(b) || b.contains(a)) continue;
        // Only what is visible counts: a tab scrolled under the strip's edge is clipped away.
        const visible = (element: HTMLElement): DOMRect => {
          const rect = element.getBoundingClientRect();
          const clip = clipOf(element).rect;
          const left = Math.max(rect.left, clip.left);
          const top = Math.max(rect.top, clip.top);
          return new DOMRect(
            left,
            top,
            Math.max(0, Math.min(rect.right, clip.right) - left),
            Math.max(0, Math.min(rect.bottom, clip.bottom) - top),
          );
        };
        const ra = visible(a);
        const rb = visible(b);
        const x = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const y = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (x > 2 && y > 2)
          problems.push({ kind: 'overlap', what: `${describe(a)} × ${describe(b)}` });
      }
    }
    // Labels and toolbar text in the pane must not break into one word or letter per line.
    for (const element of root.querySelectorAll<HTMLElement>('[data-sweep-text]')) {
      if (!element.checkVisibility()) continue;
      const line = parseFloat(getComputedStyle(element).lineHeight) || 16;
      if (element.getBoundingClientRect().height > line * 2.6)
        problems.push({ kind: 'wrapped', what: describe(element) });
    }
    return problems;
  });
}

/** Width of the narrowest text block in rendered markdown (it must never collapse to a letter). */
export async function narrowestMarkdownBlock(pane: Locator): Promise<number> {
  return pane.evaluate((root) => {
    const blocks = [
      ...root.querySelectorAll<HTMLElement>('.markdown p, .markdown h1, .markdown li'),
    ];
    return Math.min(...blocks.map((block) => block.getBoundingClientRect().width));
  });
}

export type SweepItem =
  | 'terminal'
  | 'editor'
  | 'markdown'
  | 'image'
  | 'pdf'
  | 'diff'
  | 'search'
  | 'many-files'
  | 'external-change';

export const SWEEP_ITEMS: readonly SweepItem[] = [
  'terminal',
  'editor',
  'markdown',
  'image',
  'pdf',
  'diff',
  'search',
  'many-files',
  'external-change',
];

/**
 * Opens `item` in a fresh tab next to a terminal and returns its pane. The tab holds exactly
 * two panes side by side, so one divider sets the width.
 */
export async function openSweepItem(
  app: ElectronApplication,
  page: Page,
  project: string,
  item: SweepItem,
): Promise<Locator> {
  await page.keyboard.press('Meta+T');
  await expect(page.locator('.pane')).toHaveCount(1);
  const active = page.locator('.pane[data-active="true"]');
  switch (item) {
    case 'terminal':
      await page.keyboard.press('Meta+D');
      // With its find bar open: the widest thing a terminal pane shows.
      await page.keyboard.press('Meta+F');
      await page.keyboard.type('project');
      await expect(page.locator('.find-bar')).toBeVisible();
      break;
    case 'editor':
      await quickOpen(page, 'app.ts');
      break;
    case 'markdown':
      await quickOpen(page, 'README.md');
      // The preview replaces the source in place: the tab is terminal | README (Preview).
      await page.keyboard.press('Shift+Meta+V');
      await expect(page.locator('.pane')).toHaveCount(2);
      await expect(active.locator('.markdown h1')).toBeVisible();
      break;
    case 'image':
      await quickOpen(page, 'picture.png');
      await expect(active.locator('img')).toBeVisible();
      break;
    case 'pdf':
      await quickOpen(page, 'manual.pdf');
      await expect(active.locator('canvas').first()).toBeVisible();
      break;
    case 'diff':
      await quickOpen(page, 'app.ts');
      await menuCommand(app, 'editor.openChanges');
      await expect(active.locator('.diff-view')).toBeVisible();
      break;
    case 'search':
      await page.keyboard.press('Shift+Meta+F');
      await active.locator('.search-view__input').first().fill('export');
      await page.keyboard.press('Enter');
      await expect(active.locator('.search-view')).toContainText('app.ts');
      break;
    case 'many-files':
      for (const name of [
        'app.ts',
        'render-component-with-a-long-name.tsx',
        'styles.css',
        'index.ts',
        'util.ts',
        'types.ts',
        'notes.txt',
      ])
        await quickOpen(page, name);
      break;
    case 'external-change': {
      await quickOpen(page, 'notes.txt');
      const editor = active.locator('.cm-content');
      await editor.click();
      await page.keyboard.type('mine ');
      writeTree(project, { 'notes.txt': 'changed on disk\n' });
      await expect(active.locator('.item-banner')).toBeVisible({ timeout: 15_000 });
      break;
    }
  }
  await expect(page.locator('.pane')).toHaveCount(2);
  return item === 'terminal' ? page.locator('.pane').nth(1) : active;
}

/** Closes the sweep tab without prompts. */
export async function closeSweepTab(page: Page): Promise<void> {
  await page.keyboard.press('Shift+Meta+W');
}
