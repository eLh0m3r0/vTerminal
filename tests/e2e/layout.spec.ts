import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  launchWithWorkspace,
  paneCount,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

const activePaneIndex = (page: Page): Promise<number> =>
  page
    .locator('.pane')
    .evaluateAll((panes) => panes.findIndex((pane) => pane.getAttribute('data-active') === 'true'));

const paneBoxes = (
  page: Page,
): Promise<{ x: number; y: number; width: number; height: number }[]> =>
  page.locator('.pane').evaluateAll((panes) =>
    panes.map((pane) => {
      const r = pane.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    }),
  );

test('split, focus neighbours, resize, equalise, zoom and close panes from the keyboard', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await page.keyboard.press('Meta+D');
    await expect.poll(() => paneCount(page)).toBe(2);
    await waitForPrompt(page, 1);
    await page.keyboard.press('Shift+Meta+D');
    await expect.poll(() => paneCount(page)).toBe(3);
    await waitForPrompt(page, 2);
    // Layout: [pane0 | [pane1 / pane2]] with the new bottom-right pane focused.
    expect(await activePaneIndex(page)).toBe(2);
    const [left, topRight, bottomRight] = await paneBoxes(page);
    expect(topRight?.x).toBeGreaterThan(left?.x ?? 0);
    expect(bottomRight?.y).toBeGreaterThan(topRight?.y ?? 0);

    await page.keyboard.press('Alt+Meta+ArrowUp');
    await expect.poll(() => activePaneIndex(page)).toBe(1);
    await page.keyboard.press('Alt+Meta+ArrowLeft');
    await expect.poll(() => activePaneIndex(page)).toBe(0);
    await page.keyboard.press('Alt+Meta+ArrowRight');
    await expect.poll(() => activePaneIndex(page)).toBe(1);

    // Keyboard resize moves the divider between the two columns.
    const before = (await paneBoxes(page))[0]?.width ?? 0;
    await page.keyboard.press('Control+Meta+ArrowLeft');
    await expect.poll(async () => (await paneBoxes(page))[0]?.width ?? 0).toBeLessThan(before - 10);
    // Double-click on the divider equalises again.
    await page.locator('.divider--row').first().dblclick();
    await expect
      .poll(async () => Math.abs(((await paneBoxes(page))[0]?.width ?? 0) - before))
      .toBeLessThan(3);

    // Dragging the divider resizes.
    const divider = page.locator('.divider--row').first();
    const box = await divider.boundingBox();
    if (!box) throw new Error('divider not visible');
    await page.mouse.move(box.x + box.width / 2, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 100, { steps: 5 });
    await page.mouse.up();
    await expect
      .poll(async () => (await paneBoxes(page))[0]?.width ?? 0)
      .toBeGreaterThan(before + 100);

    // Zoom shows only the active pane, and toggles back.
    await page.keyboard.press('Shift+Meta+Enter');
    await expect.poll(() => paneCount(page)).toBe(1);
    await expect(page.locator('.pane-header__badge')).toHaveText('Zoomed');
    await page.keyboard.press('Shift+Meta+Enter');
    await expect.poll(() => paneCount(page)).toBe(3);

    // ⌘W closes the active item; the pane disappears with it and the session ends.
    await page.keyboard.press('Meta+W');
    await expect.poll(() => paneCount(page)).toBe(2);
    await page.keyboard.press('Alt+Meta+W');
    await expect.poll(() => paneCount(page)).toBe(1);
    await page.keyboard.press('Meta+W');
    await expect(page.locator('.empty-state__action', { hasText: 'New Terminal' })).toBeVisible();
    await page.locator('.empty-state__action', { hasText: 'New Terminal' }).click();
    await waitForPrompt(page);
  } finally {
    await vt.dispose();
  }
});

test('pane actions sit in the tab bar; a lone pane has no header, a split gets slim ones', async () => {
  const vt = await launchWithWorkspace({ settings: { language: 'en' } });
  try {
    const { page } = vt;
    const actions = page.locator('.tab-bar .pane-actions');
    const down = actions.getByRole('button', { name: /^Split Down/ });
    await expect(actions.getByRole('button', { name: /^Split Right/ })).toBeVisible();
    await expect(down).toBeVisible();
    // The tab already names the lone terminal: no header repeats it, and no Zoom with one pane.
    await expect(page.locator('.pane-header')).toHaveCount(0);
    await expect(actions.getByRole('button', { name: /^Zoom/ })).toHaveCount(0);
    await down.click();
    await expect.poll(() => paneCount(page)).toBe(2);
    const boxes = await paneBoxes(page);
    expect(boxes[1]?.y ?? 0).toBeGreaterThan(boxes[0]?.y ?? 0);
    // Two panes: each has a header (to identify, drag and close it); Zoom joins the tab bar.
    await expect(page.locator('.pane-header')).toHaveCount(2);
    await expect(page.locator('.pane-header').getByRole('button', { name: /^Split/ })).toHaveCount(
      0,
    );
    await expect(actions.getByRole('button', { name: /^Zoom/ })).toBeVisible();
    // "Always" brings the header back for a lone pane.
    await page.locator('.pane').nth(1).click();
    await page.keyboard.press('Alt+Meta+W');
    await expect.poll(() => paneCount(page)).toBe(1);
    await expect(page.locator('.pane-header')).toHaveCount(0);
    await page.evaluate(() =>
      (
        window as unknown as {
          vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
        }
      ).vterm.settings.set('appearance.paneHeader', 'standard'),
    );
    await expect(page.locator('.pane-header')).toHaveCount(1);
  } finally {
    await vt.dispose();
  }
});

test('splitting starts the new terminal in the cwd of the split pane', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await runInTerminal(page, 'cd /usr');
    await expect(page.locator('.status-bar__cwd')).toHaveText('/usr');
    await page.keyboard.press('Meta+D');
    await waitForPrompt(page, 1);
    await runInTerminal(page, 'pwd', 1);
    await expect.poll(() => terminalText(page, 1)).toContain('\n/usr');
  } finally {
    await vt.dispose();
  }
});

test('dragging a pane header onto another pane splits there or merges into its stack', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await page.keyboard.press('Meta+D');
    await expect.poll(() => paneCount(page)).toBe(2);
    await waitForPrompt(page, 1);
    // Move the right pane below the left one: drop on the bottom edge of pane 0.
    const target = page.locator('.pane').nth(0);
    const box = await target.boundingBox();
    if (!box) throw new Error('pane not visible');
    await page
      .locator('.pane-header')
      .nth(1)
      .dragTo(target, { targetPosition: { x: box.width / 2, y: box.height - 20 } });
    await expect
      .poll(async () => {
        const boxes = await paneBoxes(page);
        return (
          boxes.length === 2 &&
          boxes[1] !== undefined &&
          boxes[0] !== undefined &&
          boxes[1].y > boxes[0].y &&
          boxes[1].x === boxes[0].x
        );
      })
      .toBe(true);
    // Drop pane 1 in the centre of pane 0: both terminals end up as item tabs of one pane.
    // (Measured once the new layout has settled: a centre computed from a box that is still
    // changing lands on an edge and splits again.)
    let lastBox = '';
    await expect
      .poll(async () => {
        const current = JSON.stringify(await page.locator('.pane').nth(0).boundingBox());
        const settled = current === lastBox;
        lastBox = current;
        return settled;
      })
      .toBe(true);
    const top = await page.locator('.pane').nth(0).boundingBox();
    if (!top) throw new Error('pane not visible');
    await page
      .locator('.pane-header')
      .nth(1)
      .dragTo(page.locator('.pane').nth(0), {
        targetPosition: { x: top.width / 2, y: top.height / 2 },
      });
    await expect.poll(() => paneCount(page)).toBe(1);
    await expect(page.locator('.pane-tab')).toHaveCount(2);
    // Drag an item tab back out to the right edge.
    const pane = await page.locator('.pane').first().boundingBox();
    if (!pane) throw new Error('pane not visible');
    await page
      .locator('.pane-tab')
      .nth(0)
      .dragTo(page.locator('.pane').first(), {
        targetPosition: { x: pane.width - 15, y: pane.height / 2 },
      });
    await expect.poll(() => paneCount(page)).toBe(2);
    await expect(page.locator('.pane-tab')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});
