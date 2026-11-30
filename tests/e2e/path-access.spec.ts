/**
 * Review finding #1, end to end: the renderer cannot make main touch paths outside what the
 * user opened (traversal, documents outside the root, downloads to arbitrary folders, silently
 * launching a script it wrote), while the legitimate outside-the-root flows keep working.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import type { VtermBridge } from '@shared/ipc/contract';
import {
  dialogCalls,
  answerDialogs,
  launchWithWorkspace,
  metaClickTerminalText,
  runInTerminal,
  terminalText,
} from './helpers/app';
import { editorContent } from './helpers/editor';

async function recordOpenPath(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __vtOpenedPaths?: string[] }).__vtOpenedPaths = opened;
    (shell as unknown as { openPath: (path: string) => Promise<string> }).openPath = (path) => {
      opened.push(path);
      return Promise.resolve('');
    };
  });
}

const openedPaths = (app: ElectronApplication): Promise<string[]> =>
  app.evaluate(() => (globalThis as { __vtOpenedPaths?: string[] }).__vtOpenedPaths ?? []);

test('IPC refuses traversal and documents outside the workspace; launchers need a confirmation', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app, project, home } = vt;
    const outside = join(home, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'victim.txt'), 'keep me');
    await recordOpenPath(app);
    const result = await page.evaluate(
      async ({ root, outsideDir }) => {
        const workspaceId = document
          .querySelector('[data-workspace-id]')
          ?.getAttribute('data-workspace-id');
        if (!workspaceId) throw new Error('no workspace');
        const { explorer, documents } = (window as unknown as { vterm: VtermBridge }).vterm;
        const format = { encoding: 'utf8', bom: false, eol: 'lf' } as const;
        return {
          traversalDelete: await explorer.delete(workspaceId, [`${root}/../outside/victim.txt`]),
          readOutside: await documents.read(workspaceId, `${outsideDir}/victim.txt`, {
            allowLarge: false,
          }),
          writeOutside: await documents.write(
            workspaceId,
            `${outsideDir}/evil.command`,
            'touch pwned',
            format,
          ),
          download: await explorer.transfer({
            jobId: 'export-1',
            workspaceId,
            kind: 'export',
            sources: [`${root}/run.command`],
            targetDir: outsideDir,
          }),
          writeInside: await documents.write(
            workspaceId,
            `${root}/run.command`,
            '#!/bin/sh\ntouch pwned\n',
            format,
          ),
        };
      },
      { root: project, outsideDir: outside },
    );
    expect(result.traversalDelete).toMatchObject({
      ok: false,
      error: { code: 'invalid-arguments' },
    });
    expect(result.readOutside).toMatchObject({ ok: false, error: { code: 'outside-workspace' } });
    expect(result.writeOutside).toMatchObject({ ok: false, error: { code: 'outside-workspace' } });
    expect(result.download).toMatchObject({ ok: false, error: { code: 'outside-workspace' } });
    expect(result.writeInside).toMatchObject({ ok: true });
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('keep me');

    // Writing a script into the workspace is fine; opening it with its default app asks first.
    await answerDialogs(app, 1); // Cancel
    const opened = await page.evaluate(
      async (path) => {
        const workspaceId = document
          .querySelector('[data-workspace-id]')
          ?.getAttribute('data-workspace-id');
        return (window as unknown as { vterm: VtermBridge }).vterm.documents.openWithDefaultApp(
          workspaceId ?? '',
          path,
        );
      },
      join(project, 'run.command'),
    );
    expect(opened).toMatchObject({ ok: true });
    const sheets = await dialogCalls(app);
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.message).toBe('Open “run.command”?');
    expect(await openedPaths(app)).toEqual([]);
  } finally {
    await vt.dispose();
  }
});

test('a ⌘-clicked terminal path outside the workspace opens, edits and saves', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, home } = vt;
    const file = join(home, 'outside', 'notes.txt');
    mkdirSync(join(home, 'outside'));
    writeFileSync(file, 'outside text\n');
    await runInTerminal(page, `echo ${file}`);
    await expect.poll(() => terminalText(page)).toContain(`\n${file}`);
    await metaClickTerminalText(page, new RegExp(`^${file}`), 3);
    await expect(editorContent(page)).toHaveText('outside text');
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('edited');
    await page.keyboard.press('Meta+S');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe('outside text\nedited');
  } finally {
    await vt.dispose();
  }
});
