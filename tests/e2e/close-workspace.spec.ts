/**
 * Review finding #10: Cancel on the save sheet while closing a workspace keeps the workspace —
 * no item closed, no session ended, the unsaved text still there.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import { launchWithWorkspace, menuCommand } from './helpers/app';
import { editorContent, modifiedMarks, quickOpen } from './helpers/editor';

/** Answers the next native message boxes with `responses`, in order. */
async function answerInOrder(
  app: ElectronApplication,
  responses: readonly number[],
): Promise<void> {
  await app.evaluate(({ dialog }, queue) => {
    const pending = [...queue];
    const calls: unknown[] = [];
    (globalThis as { __vtOrderedCalls?: unknown[] }).__vtOrderedCalls = calls;
    const fake = (...args: unknown[]): Promise<{ response: number; checkboxChecked: boolean }> => {
      calls.push(args[args.length - 1]);
      return Promise.resolve({ response: pending.shift() ?? 1, checkboxChecked: false });
    };
    (dialog as unknown as { showMessageBox: typeof fake }).showMessageBox = fake;
  }, responses);
}

async function orderedCalls(app: ElectronApplication): Promise<{ message?: string }[]> {
  return app.evaluate(
    () =>
      ((globalThis as { __vtOrderedCalls?: unknown[] }).__vtOrderedCalls ?? []) as {
        message?: string;
      }[],
  );
}

test('closing a workspace and cancelling the save sheet keeps everything', async () => {
  const vt = await launchWithWorkspace();
  const client = await DaemonClient.connect(homeLayout(vt.home).socket);
  try {
    const { page, app, project } = vt;
    writeFileSync(join(project, 'notes.ts'), 'const a = 1;\n');
    await quickOpen(page, 'notes.ts');
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('// unsaved');
    await expect(modifiedMarks(page)).toHaveCount(1);
    const panes = await page.locator('.pane').count();
    const [session] = await client.request('list', {});
    expect(session?.status).toBe('running');

    // "Close workspace" (a shell runs: confirm) → "Save changes?" → Cancel.
    await answerInOrder(app, [0, 2]);
    await menuCommand(app, 'workspace.close');
    await expect.poll(async () => (await orderedCalls(app)).length).toBe(2);
    expect((await orderedCalls(app))[1]?.message).toContain('“notes.ts”');
    await expect(page.locator('[data-workspace-id]')).toHaveCount(1);
    await expect(modifiedMarks(page)).toHaveCount(1);
    await expect(editorContent(page)).toContainText('// unsaved');
    expect(await page.locator('.pane').count()).toBe(panes);
    expect((await client.request('list', {})).map((s) => [s.id, s.status])).toEqual([
      [session?.id, 'running'],
    ]);

    // Don't Save closes it for real: workspace gone, session ended.
    await answerInOrder(app, [0, 1]);
    await menuCommand(app, 'workspace.close');
    await expect(page.locator('[data-workspace-id]')).toHaveCount(0);
    await expect.poll(async () => (await client.request('list', {})).length).toBe(0);
  } finally {
    client.close();
    await vt.dispose();
  }
});
