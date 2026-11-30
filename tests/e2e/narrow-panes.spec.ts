/**
 * Every pane item type stays usable in narrow panes (UX review 2: B2, B3, B5, B6): at 280, 400
 * and 640 px no control is clipped or covered by another, no label breaks into a column of
 * words, markdown keeps a readable measure, and item tabs keep readable titles. One screenshot
 * per item type and width goes to the test output (and to docs/screenshots/ux/narrow when
 * VTE_UX_SCREENSHOTS is set, see ux-screenshots.spec.ts).
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { answerDialogs, launchWithWorkspace, repoRoot } from './helpers/app';
import {
  closeSweepTab,
  narrowestMarkdownBlock,
  openSweepItem,
  paneProblems,
  prepareWindow,
  setPaneWidth,
  SWEEP_ITEMS,
  SWEEP_WIDTHS,
  writeSweepProject,
} from './helpers/sweep';

const docs = process.env.VTE_UX_SCREENSHOTS
  ? join(repoRoot, 'docs', 'screenshots', 'ux', 'narrow')
  : null;

for (const scheme of docs ? (['dark', 'light'] as const) : (['dark'] as const)) {
  test(`narrow panes (${scheme}): every item type at ${SWEEP_WIDTHS.join(' / ')} px`, async () => {
    const testInfo = test.info();
    test.setTimeout(240_000);
    const vt = await launchWithWorkspace({
      settings: { 'appearance.colorScheme': scheme, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { app, page, project } = vt;
      writeSweepProject(project);
      await prepareWindow(app, page);
      // Closing the tab with the edited file: "Don't Save".
      await answerDialogs(app, 1);
      const out = docs ?? testInfo.outputPath('narrow');
      mkdirSync(out, { recursive: true });
      const problems: string[] = [];
      for (const item of SWEEP_ITEMS) {
        const pane = await openSweepItem(app, page, project, item);
        console.log('SWEEPITEM', item);
        for (const width of SWEEP_WIDTHS) {
          await setPaneWidth(page, pane, width);
          // Container queries and observers settle within a frame or two.
          await page.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          );
          await pane.screenshot({ path: join(out, `${item}-${width}-${scheme}.png`) });
          problems.push(
            ...(await paneProblems(pane)).map((p) => `${item}@${width}: ${p.kind} ${p.what}`),
          );
          if (item === 'markdown')
            expect(await narrowestMarkdownBlock(pane), `markdown at ${width}px`).toBeGreaterThan(
              200,
            );
          if (item === 'many-files') {
            // Item tabs keep readable titles (never just icons): a title is either shown in
            // full or keeps at least ~8 characters plus its extension; the strip scrolls.
            const titles = await pane.locator('.pane-tab__title').evaluateAll((elements) =>
              elements.map((element) => ({
                text: element.textContent,
                width: element.getBoundingClientRect().width,
                full: element.scrollWidth <= element.clientWidth + 1,
              })),
            );
            expect(titles.length).toBe(7);
            for (const title of titles)
              expect(title.full || title.width >= 80, JSON.stringify(title)).toBe(true);
          }
        }
        await closeSweepTab(page);
        await expect(page.locator('.pane-area .pane')).toHaveCount(1);
      }
      expect(problems).toEqual([]);
    } finally {
      await vt.dispose();
    }
  });
}
