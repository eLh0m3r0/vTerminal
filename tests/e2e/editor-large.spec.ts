import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { launchWithWorkspace } from './helpers/app';
import { editorContent } from './helpers/editor';

/** ~5 MB of TypeScript: big enough that reading and highlighting it are noticeable. */
function bigSource(): string {
  const line = 'export const value_0000000 = { name: "an example", count: 42, ok: true };\n';
  const lines: string[] = [];
  for (let i = 0; lines.length * line.length < 5 * 1024 * 1024; i += 1)
    lines.push(line.replace('0000000', String(i).padStart(7, '0')));
  return lines.join('');
}

test('a 5 MB file shows its loading state in the first frame and its content soon after', async () => {
  // Review 5, Q6: opening a 5 MB file took 1.6 s with nothing on screen.
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    writeFileSync(join(project, 'big.ts'), bigSource());
    await page.keyboard.press('Meta+P');
    const input = page.getByRole('combobox', { name: 'Quick open' });
    await input.fill('big.ts');
    await expect(page.locator('.palette__option').first()).toContainText('big.ts');
    // Watch the DOM from inside the page: when the placeholder and the text first appear,
    // counted in animation frames and milliseconds from the keypress.
    await page.evaluate(() => {
      const marks: Record<string, number> = { longest: 0 };
      let started = performance.now();
      let frames = 0;
      // The longest main-thread block while the file opens (the UI is frozen that long).
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          marks.longest = Math.max(marks.longest ?? 0, Math.round(entry.duration));
      }).observe({ type: 'longtask' });
      const tick = (): void => {
        frames += 1;
        if (!marks.content) requestAnimationFrame(tick);
      };
      const check = (): void => {
        if (marks.loading === undefined && document.querySelector('.item-message[aria-busy]'))
          marks.loading = performance.now() - started;
        if (marks.loadingFrame === undefined && marks.loading !== undefined)
          marks.loadingFrame = frames;
        if (marks.content === undefined && document.querySelector('.cm-content .cm-line'))
          marks.content = performance.now() - started;
        if (marks.highlighted === undefined && document.querySelector('.cm-content .cm-line span'))
          marks.highlighted = performance.now() - started;
      };
      new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
      window.addEventListener(
        'keydown',
        () => {
          started = performance.now();
          requestAnimationFrame(tick);
        },
        { capture: true, once: true },
      );
      (window as unknown as { openMarks: Record<string, number> }).openMarks = marks;
    });
    await page.keyboard.press('Enter');
    await expect(editorContent(page)).toContainText('export const value_0000000', {
      timeout: 15_000,
    });
    // Highlighting follows (parsed in the background, the visible part first).
    await expect(editorContent(page).locator('.cm-line span').first()).toBeVisible();
    const marks = await page.evaluate(
      () => (window as unknown as { openMarks: Record<string, number> }).openMarks,
    );
    console.log(`editor-large: ${JSON.stringify(marks)}`);
    // The placeholder is on screen before the next frame is painted, long before the text.
    expect(marks.loading).toBeDefined();
    expect(marks.loadingFrame).toBeLessThanOrEqual(1);
    expect(marks.content).toBeGreaterThan(marks.loading ?? 0);
    expect(marks.content).toBeLessThan(5_000);
    // Never frozen for long: reading and decoding happen in main, parsing is incremental.
    expect(marks.longest).toBeLessThan(500);
  } finally {
    await vt.dispose();
  }
});
