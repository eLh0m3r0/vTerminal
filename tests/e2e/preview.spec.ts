import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { expect, test } from './helpers/test';
import { answerNextMenu, launchApp, launchWithWorkspace, paneCount, readText } from './helpers/app';
import { editorContent, quickOpen } from './helpers/editor';
import { pdf, png } from './helpers/fixtures';

const HOSTILE = [
  '# Title',
  '',
  '- [x] done',
  '- [ ] open',
  '',
  '```ts',
  'const answer: number = 42;',
  '```',
  '',
  '![local](img/dot.png)',
  '![remote](https://example.com/tracker.png)',
  '',
  '<script>window.__xss = "script"</script>',
  '<img src="x" onerror="window.__xss = \'onerror\'">',
  '<iframe src="https://example.com"></iframe>',
  '<svg onload="window.__xss = \'svg\'"><circle r="5"/></svg>',
  '<style>body { display: none }</style>',
  '<form action="https://example.com"><input type="text" name="q"><button>go</button></form>',
  '<a href="javascript:window.__xss=\'link\'" onclick="window.__xss=\'click\'">bad link</a>',
  '<div style="background:url(https://example.com/x)">styled</div>',
  '<div class="toast toast--error palette" id="root" name="vterm" role="alert" aria-labelledby="root">fake toast</div>',
  '<pre><code class="language-ts evil">let x = 1;</code></pre>',
  '',
  '[jump](#title) [web](https://example.com/docs) [other](other.md)',
].join('\n');

/**
 * Writes `content` to `path` again and again (idempotent) until `locator` shows `text`: a file
 * watcher that has just been set up may miss the first change (ARCHITECTURE.md §7 "Waiting").
 */
async function writeUntilShown(
  path: string,
  content: string | Uint8Array,
  locator: Locator,
  text: string,
): Promise<void> {
  await expect
    .poll(
      async () => {
        writeFileSync(path, content);
        return (
          await locator
            .first()
            .textContent({ timeout: 1000 })
            .catch(() => null)
        )?.trim();
      },
      { timeout: 20_000, intervals: [250, 500, 1000] },
    )
    .toBe(text);
}

test('markdown preview renders GFM, sanitises everything dangerous and updates live', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project, app } = vt;
    mkdirSync(join(project, 'img'));
    writeFileSync(join(project, 'img', 'dot.png'), png(6, 4));
    writeFileSync(join(project, 'README.md'), HOSTILE);
    writeFileSync(join(project, 'other.md'), '# Other');
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __vtOpened?: string[] }).__vtOpened = opened;
      (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = (
        url,
      ) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    await quickOpen(page, 'README.md');
    const panes = await paneCount(page);
    await page.keyboard.press('Shift+Meta+V');
    const markdown = page.locator('.markdown');
    await expect(markdown.locator('h1')).toHaveText('Title');
    // In place: the file's own item shows it, with the switch in its pane header.
    expect(await paneCount(page)).toBe(panes);
    await expect(
      page.locator('.pane-header .markdown-switch [aria-checked="true"]'),
    ).toHaveAttribute('data-view', 'preview');
    await expect(page.locator('.pane-header', { hasText: '(Preview)' })).toHaveCount(0);
    await expect(markdown.locator('input[type=checkbox]')).toHaveCount(2);
    await expect(markdown.locator('input[type=checkbox]').first()).toBeChecked();
    await expect(markdown.locator('pre code .tok-keyword').first()).toHaveText('const');

    // Nothing executable or remote survived.
    const audit = await markdown.evaluate((root) => ({
      forbidden: root.querySelectorAll('script, iframe, svg, style, form, button, object, embed')
        .length,
      textInputs: root.querySelectorAll('input:not([type=checkbox])').length,
      handlers: [...root.querySelectorAll('*')].flatMap((el) =>
        [...el.attributes]
          .filter((a) => a.name.startsWith('on') || a.name === 'style')
          .map((a) => a.name),
      ),
      javascriptLinks: [...root.querySelectorAll('a')].filter((a) =>
        /^javascript:/i.test(a.getAttribute('href') ?? ''),
      ).length,
      images: [...root.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? ''),
      blocked: root.querySelector('.markdown__blocked-image')?.textContent,
      // Raw HTML cannot use app classes, ids outside the preview namespace or ARIA wiring.
      classes: [
        ...new Set([...root.querySelectorAll('[class]')].flatMap((el) => [...el.classList])),
      ].filter((name) => !name.startsWith('tok-')),
      ids: [...root.querySelectorAll('[id]')].map((el) => el.id),
      identity: [...root.querySelectorAll('[name], [role], [aria-labelledby]')].length,
    }));
    expect(audit.classes.sort()).toEqual(
      ['language-ts', 'markdown__blocked-image', 'task-list-item'].sort(),
    );
    expect(audit.ids).toEqual(['md-title', 'md-root']);
    expect(audit.identity).toBe(0);
    await expect(markdown.getByText('fake toast')).toBeVisible();
    expect(audit.forbidden).toBe(0);
    expect(audit.textInputs).toBe(0);
    expect(audit.handlers).toEqual([]);
    expect(audit.javascriptLinks).toBe(0);
    expect(audit.images.every((src) => src.startsWith('vterm-file://'))).toBe(true);
    expect(audit.blocked).toContain('https://example.com/tracker.png');
    // The local image really loads through the file protocol.
    await expect
      .poll(() =>
        markdown
          .locator('img[alt="local"]')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(6);
    expect(await page.evaluate(() => (window as { __xss?: string }).__xss)).toBeUndefined();

    // Links: web links only open on click, in the browser; relative ones open the file.
    await markdown.getByText('bad link').click();
    await markdown.getByRole('link', { name: 'web' }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as { __vtOpened?: string[] }).__vtOpened))
      .toEqual(['https://example.com/docs']);
    expect(await page.evaluate(() => (window as { __xss?: string }).__xss)).toBeUndefined();

    // Side by side: typing in the source updates the rendered side live.
    await page.getByRole('radio', { name: 'Side by Side' }).click();
    const source = page.locator('.preview-item__source .cm-content');
    await expect(source).toBeVisible();
    await source.click({ position: { x: 40, y: 8 } });
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.type('## Live heading\n\n');
    await expect(markdown.locator('h2')).toHaveText('Live heading');
    await page.getByRole('radio', { name: 'Source' }).click();
    await expect(markdown).toHaveCount(0);
    await page.getByRole('radio', { name: 'Preview' }).click();
    await expect(markdown.locator('h2')).toHaveText('Live heading');

    // External change of the file (buffer still dirty → conflict, so save first) re-renders.
    await page.keyboard.press('Meta+S');
    await expect.poll(() => readText(join(project, 'README.md'))).toContain('## Live heading');
    await expect(page.getByRole('img', { name: 'Unsaved changes' })).toHaveCount(0);
    // The document's watcher starts asynchronously and FSEvents may miss a change that comes
    // too early (on a loaded machine, easily): the change is repeated until it is reported.
    await writeUntilShown(
      join(project, 'README.md'),
      '# Rewritten outside',
      markdown.locator('h1'),
      'Rewritten outside',
    );

    await markdown.locator('h1').click();
    await writeUntilShown(
      join(project, 'README.md'),
      '[other](other.md)',
      markdown.locator('a'),
      'other',
    );
    await markdown.getByRole('link', { name: 'other' }).click();
    await expect(page.locator('.markdown h1').filter({ hasText: 'Other' })).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('images: fit, actual size, zoom, dimensions; live reload when the file changes', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    writeFileSync(join(project, 'pic.png'), png(40, 20));
    await quickOpen(page, 'pic.png');
    const image = page.locator('.image-view__image');
    await expect(page.locator('[data-image-size]')).toHaveText('40 × 20 px');
    await page.getByRole('button', { name: 'Actual Size' }).click();
    await expect(image).toHaveCSS('width', '40px');
    await page.getByRole('button', { name: 'Zoom In' }).click();
    await expect(image).toHaveCSS('width', '60px');
    await expect(page.locator('.preview-toolbar__value')).toHaveText('150 %');
    await page.getByRole('button', { name: 'Zoom Out' }).click();
    await page.getByRole('button', { name: 'Zoom Out' }).click();
    await expect(image).toHaveCSS('width', '30px');
    await writeUntilShown(
      join(project, 'pic.png'),
      png(10, 30),
      page.locator('[data-image-size]'),
      '10 × 30 px',
    );

    writeFileSync(join(project, 'broken.png'), 'not an image');
    await quickOpen(page, 'broken.png');
    await expect(page.getByText('The image could not be displayed')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('PDF: a 500-page document is virtualised (few canvases, lazy sizes, review #25)', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    const count = 500;
    // Page 300 is landscape: its real size only becomes known when it is rendered.
    const sizes = Array.from({ length: count }, (_, i) =>
      i === 299 ? ([792, 612] as const) : ([612, 792] as const),
    );
    writeFileSync(
      join(project, 'long.pdf'),
      pdf(
        Array.from({ length: count }, (_, i) => `Page ${i + 1}`),
        sizes,
      ),
    );
    const started = Date.now();
    await quickOpen(page, 'long.pdf');
    await expect(page.getByText(`of ${count}`)).toBeVisible();
    await expect(page.locator('.pdf-view__page[data-page="1"]')).toBeVisible();
    console.log(`pdf: ${count} pages, first page shown after ${Date.now() - started} ms`);
    const canvases = (): Promise<number> => page.locator('.pdf-view__page').count();
    expect(await canvases()).toBeLessThanOrEqual(8);
    // The scroll area is as tall as all pages, without them existing.
    const scrollHeight = await page.locator('.pdf-view__scroll').evaluate((el) => el.scrollHeight);
    const pageHeight = await page
      .locator('.pdf-view__page[data-page="1"]')
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(scrollHeight).toBeGreaterThan(pageHeight * (count - 1));

    // Jump to page 400: only pages around it exist, page 1 is gone (its canvas released).
    const input = page.getByRole('spinbutton', { name: 'Page' });
    await input.fill('400');
    await expect(page.locator('.pdf-view__page[data-page="400"]')).toBeVisible();
    await expect(page.locator('.pdf-view__page[data-page="1"]')).toHaveCount(0);
    expect(await canvases()).toBeLessThanOrEqual(8);

    // Page 300 shows in its real (landscape) size once it is reached.
    await input.fill('300');
    const landscape = page.locator('.pdf-view__page[data-page="300"]');
    await expect
      .poll(() =>
        landscape.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return box.width > box.height;
        }),
      )
      .toBe(true);
    // Page 301 still follows right below it.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const a = document
            .querySelector('.pdf-view__page[data-page="300"]')
            ?.getBoundingClientRect();
          const b = document
            .querySelector('.pdf-view__page[data-page="301"]')
            ?.getBoundingClientRect();
          return a && b ? Math.round(b.top - a.bottom) : null;
        }),
      )
      .toBe(12);
  } finally {
    await vt.dispose();
  }
});

test('PDF: zooming in never allocates a canvas over the cap; pages stay painted (round 2 M12)', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    writeFileSync(join(project, 'a4.pdf'), pdf(['Big'], [[595, 842]]));
    await quickOpen(page, 'a4.pdf');
    const canvas = page.locator('.pdf-view__page[data-page="1"]');
    await expect(canvas).toBeVisible();
    // Up to the largest zoom step (1600 %).
    for (let i = 0; i < 12; i++) await page.getByRole('button', { name: 'Zoom In' }).click();
    await expect(page.locator('.preview-toolbar__value')).toHaveText('1600 %');
    // The rendering at the new zoom arrives when the renderer is idle; until then CSS stretches.
    await expect
      .poll(() =>
        canvas.evaluate((el) => {
          const c = el as HTMLCanvasElement;
          return { pixels: c.width * c.height, cssWidth: c.getBoundingClientRect().width };
        }),
      )
      .toMatchObject({ cssWidth: 595 * 16 });
    await expect
      .poll(() => canvas.evaluate((el) => (el as HTMLCanvasElement).width))
      .toBeGreaterThan(2000);
    const pixels = await canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return c.width * c.height;
    });
    expect(pixels).toBeLessThanOrEqual(2 ** 25);
    // Still painted (the text "Big" sits near the top left at 72 pt, 24 pt high).
    await expect
      .poll(() =>
        canvas.evaluate((el) => {
          const c = el as HTMLCanvasElement;
          const scale = c.width / 595;
          const data =
            c.getContext('2d')?.getImageData(0, 0, Math.ceil(200 * scale), Math.ceil(150 * scale))
              .data ?? [];
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 255) < 128) dark++;
          return dark;
        }),
      )
      .toBeGreaterThan(50);
  } finally {
    await vt.dispose();
  }
});

test('PDF: the file changing on disk reloads it without failed page requests (round 2 low)', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    const file = join(project, 'live.pdf');
    writeFileSync(file, pdf(['One', 'Two', 'Three']));
    await page.evaluate(() => {
      const failures: string[] = [];
      (window as unknown as { __vtRejections: string[] }).__vtRejections = failures;
      window.addEventListener('unhandledrejection', (event) => {
        failures.push(String(event.reason));
      });
    });
    await quickOpen(page, 'live.pdf');
    await expect(page.getByText('of 3')).toBeVisible();
    for (let i = 0; i < 4; i++) {
      writeFileSync(file, pdf(['A', 'B', 'C', 'D', 'E'].slice(0, 2 + i)));
      await expect(page.getByText(`of ${2 + i}`)).toBeVisible();
    }
    await expect(page.locator('.pdf-view__page[data-page="1"]')).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as { __vtRejections: string[] }).__vtRejections),
    ).toEqual([]);
  } finally {
    await vt.dispose();
  }
});

test('PDF: pages render with pdf.js (no network), navigation and zoom', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    writeFileSync(join(project, 'doc.pdf'), pdf(['First page', 'Second page']));
    await quickOpen(page, 'doc.pdf');
    await expect(page.locator('.pdf-view__page')).toHaveCount(2);
    await expect(page.getByText('of 2')).toBeVisible();
    // The first page was painted (not blank).
    await expect
      .poll(() =>
        page.locator('.pdf-view__page[data-page="1"]').evaluate((canvas) => {
          const c = canvas as HTMLCanvasElement;
          const data = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data ?? [];
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 255) < 128) dark++;
          return dark;
        }),
      )
      .toBeGreaterThan(50);
    await page.getByRole('button', { name: 'Next Page' }).click();
    await expect(page.getByRole('spinbutton', { name: 'Page' })).toHaveValue('2');
    const width = await page
      .locator('.pdf-view__page')
      .first()
      .evaluate((el) => el.clientWidth);
    await page.getByRole('button', { name: 'Zoom In' }).click();
    await expect
      .poll(() =>
        page
          .locator('.pdf-view__page')
          .first()
          .evaluate((el) => el.clientWidth),
      )
      .toBeGreaterThan(width);

    writeFileSync(join(project, 'bad.pdf'), 'not a pdf');
    await quickOpen(page, 'bad.pdf');
    await expect(page.getByText('The PDF could not be displayed')).toBeVisible();
    await expect(editorContent(page)).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('Markdown views in place: setting, ⌥⌘V, per-file memory, save and dirty state in every view, explorer Open Preview', async () => {
  const vt = await launchWithWorkspace({ settings: { 'editor.markdownView': 'preview' } });
  try {
    const { app, page, project } = vt;
    writeFileSync(join(project, 'notes.md'), '# Notes\n\nFirst line.\n');
    writeFileSync(join(project, 'plan.md'), '# Plan\n');
    // The setting: Markdown opens rendered.
    await quickOpen(page, 'notes.md');
    const markdown = page.locator('.markdown');
    await expect(markdown.locator('h1')).toHaveText('Notes');
    const switcher = page.locator('.pane-header .markdown-switch');
    await expect(switcher.locator('[aria-checked="true"]')).toHaveAttribute('data-view', 'preview');
    // ⌥⌘V: side by side; edits show the unsaved dot and render live; ⌘S saves.
    await page.keyboard.press('Alt+Meta+V');
    const source = page.locator('.preview-item__source .cm-content');
    await expect(source).toBeVisible();
    await source.click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('\nAdded.');
    await expect(markdown).toContainText('Added.');
    await expect(page.getByRole('img', { name: 'Unsaved changes' }).first()).toBeVisible();
    // Back to Preview: still unsaved, and ⌘S saves from there too.
    await page.keyboard.press('Shift+Meta+V');
    await expect(source).toBeHidden();
    await expect(page.getByRole('img', { name: 'Unsaved changes' }).first()).toBeVisible();
    await page.keyboard.press('Meta+S');
    await expect.poll(() => readText(join(project, 'notes.md'))).toContain('Added.');
    await expect(page.getByRole('img', { name: 'Unsaved changes' })).toHaveCount(0);
    // ⇧⌘V again: Source, in place; the view is remembered for the file.
    await page.keyboard.press('Shift+Meta+V');
    await expect(markdown).toHaveCount(0);
    await expect(page.locator('.pane-header .cm-content, .pane .cm-content').first()).toBeVisible();
    await page.keyboard.press('Meta+W');
    await quickOpen(page, 'notes.md');
    await expect(switcher.locator('[aria-checked="true"]')).toHaveAttribute('data-view', 'source');
    await expect(markdown).toHaveCount(0);
    // The switch is a keyboard radio group.
    await switcher.locator('[aria-checked="true"]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(switcher.locator('[aria-checked="true"]')).toHaveAttribute('data-view', 'preview');
    // Explorer › Open Preview opens another file rendered.
    await page.keyboard.press('Shift+Meta+E');
    const row = page.locator('[data-explorer] [role="treeitem"]', { hasText: 'plan.md' });
    await row.click();
    await answerNextMenu(app, 'openPreview');
    await row.click({ button: 'right' });
    await expect(page.locator('.markdown h1').filter({ hasText: 'Plan' })).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('markdown Preview keeps the conflict banner and its buttons reachable', async () => {
  const vt = await launchWithWorkspace({ settings: { 'editor.markdownView': 'preview' } });
  try {
    const { page, project } = vt;
    writeFileSync(join(project, 'doc.md'), '# Doc\n');
    await quickOpen(page, 'doc.md');
    await expect(page.locator('.markdown h1')).toHaveText('Doc');
    // Make the buffer dirty from Source, then go back to Preview.
    await page.keyboard.press('Alt+Meta+V');
    const source = page.locator('.preview-item__source .cm-content');
    await source.click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('\nmine');
    await page.keyboard.press('Shift+Meta+V');
    await expect(source).toBeHidden();
    // Someone else changes the file: the banner shows in Preview, and Keep mine works.
    const banner = page.locator('.item-banner');
    await expect
      .poll(
        async () => {
          writeFileSync(join(project, 'doc.md'), '# Doc\n\ntheirs\n');
          return banner.isVisible();
        },
        { timeout: 20_000, intervals: [250, 500, 1000] },
      )
      .toBe(true);
    await expect(banner).toContainText('changed on disk');
    await expect(banner.getByRole('button', { name: 'Compare' })).toBeVisible();
    await banner.getByRole('button', { name: 'Keep mine' }).click();
    await expect(banner).toBeHidden();
    await expect(page.locator('.markdown')).toContainText('mine');
  } finally {
    await vt.dispose();
  }
});

test('a Markdown file closed before quitting reopens in the view it was left in after a relaunch', async () => {
  let vt = await launchWithWorkspace();
  const { home, project } = vt;
  try {
    writeFileSync(join(project, 'left.md'), '# Left\n');
    await quickOpen(vt.page, 'left.md');
    await vt.page.locator('.pane-header .markdown-switch [data-view="split"]').click();
    await expect(vt.page.locator('.markdown h1')).toHaveText('Left');
    await vt.page.keyboard.press('Meta+W');
    await vt.quit();
    // Relaunch (same home, same workspace): the file is not open any more.
    vt = Object.assign(await launchApp({ home, args: [project] }), { project });
    await quickOpen(vt.page, 'left.md');
    await expect(
      vt.page.locator('.pane-header .markdown-switch [aria-checked="true"]'),
    ).toHaveAttribute('data-view', 'split');
    await expect(vt.page.locator('.markdown h1')).toHaveText('Left');
  } finally {
    await vt.dispose();
  }
});
