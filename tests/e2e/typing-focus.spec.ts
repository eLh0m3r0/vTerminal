/**
 * UX review 2, B11: a keystroke typed right after moving the focus to another terminal must
 * reach that terminal — never get lost, never land in the terminal the focus came from. Each
 * pane runs `cat` into its own file; the test alternates between them as fast as Playwright can
 * type, by click and by keyboard, and compares the files byte for byte.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, runInTerminal, terminalText, waitForPrompt } from './helpers/app';

const ROUNDS = 40;

const terminal = (page: Page, index: number) =>
  page.locator('[data-terminal] .xterm-screen').nth(index);

async function startRecorders(page: Page, project: string): Promise<void> {
  await page.keyboard.press('Meta+D');
  await waitForPrompt(page, 1);
  await runInTerminal(page, `stty -echo; cat > ${join(project, 'left.txt')}`, 0);
  await runInTerminal(page, `stty -echo; cat > ${join(project, 'right.txt')}`, 1);
  // Both cats are reading (the prompt is gone and nothing else is printed).
  await expect.poll(() => terminalText(page, 0)).toMatch(/left\.txt\s*$/);
  await expect.poll(() => terminalText(page, 1)).toMatch(/right\.txt\s*$/);
}

async function finish(page: Page, project: string): Promise<{ left: string; right: string }> {
  for (const index of [0, 1]) {
    await terminal(page, index).click();
    await page.keyboard.press('Control+D');
  }
  await waitForPrompt(page, 0);
  await waitForPrompt(page, 1);
  return {
    left: readFileSync(join(project, 'left.txt'), 'utf8'),
    right: readFileSync(join(project, 'right.txt'), 'utf8'),
  };
}

const expected = (side: string): string =>
  Array.from({ length: ROUNDS }, (_, round) => `${side}-${round}-echo pane-marker\n`).join('');

test('typing right after clicking into another terminal loses or misroutes nothing', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    await startRecorders(page, project);
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const [index, side] of [
        [0, 'left'],
        [1, 'right'],
      ] as const) {
        await terminal(page, index).click();
        await page.keyboard.type(`${side}-${round}-echo pane-marker`);
        await page.keyboard.press('Enter');
      }
    }
    const { left, right } = await finish(page, project);
    expect(left).toBe(expected('left'));
    expect(right).toBe(expected('right'));
  } finally {
    await vt.dispose();
  }
});

test('typing right after moving the focus with the keyboard loses or misroutes nothing', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    await startRecorders(page, project);
    await terminal(page, 0).click();
    for (let round = 0; round < ROUNDS; round += 1) {
      await page.keyboard.type(`left-${round}-echo pane-marker`);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Alt+Meta+ArrowRight');
      await page.keyboard.type(`right-${round}-echo pane-marker`);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Alt+Meta+ArrowLeft');
    }
    const { left, right } = await finish(page, project);
    expect(left).toBe(expected('left'));
    expect(right).toBe(expected('right'));
  } finally {
    await vt.dispose();
  }
});

test('alternating between two zsh prompts by click keeps every command intact', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    await page.keyboard.press('Meta+D');
    await waitForPrompt(page, 1);
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const [index, side] of [
        [0, 'left'],
        [1, 'right'],
      ] as const) {
        await terminal(page, index).click();
        await page.keyboard.type(`echo ${side}-${round} >> ${side}.log`);
        await page.keyboard.press('Enter');
      }
    }
    const read = (side: string): string => {
      try {
        return readFileSync(join(project, `${side}.log`), 'utf8');
      } catch {
        return '';
      }
    };
    const want = (side: string): string =>
      Array.from({ length: ROUNDS }, (_, r) => `${side}-${r}\n`).join('');
    await expect.poll(() => read('left'), { timeout: 20000 }).toBe(want('left'));
    await expect.poll(() => read('right'), { timeout: 20000 }).toBe(want('right'));
  } finally {
    await vt.dispose();
  }
});
